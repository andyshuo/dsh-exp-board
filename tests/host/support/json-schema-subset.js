// Copy of the host's enforced JSON Schema subset, used because
// `@deepseek-ai/dsh-tools` cannot be imported from this linked plugin.
//
// Source of truth: dsh-tools `src/json-schema.ts` (`assertSupportedJsonSchema`),
// shipped inside the DSH app bundle. The registry applies that check to a
// tool's `output.schema` on registration, so the same rules are a meaningful
// conformance gate for the plain-JSON `parameters` these tools declare.
//
// The subset is: one scalar `type` (or `oneOf`), object `properties` /
// `required` / boolean `additionalProperties`, array `items`, type-correct
// `enum` / `const`, and the `description` / `title` / `default` / `examples`
// annotations. Anything else is rejected rather than silently ignored.

const CONSTRAINT_KEYWORDS = new Set([
  'type',
  'oneOf',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
]);
const ANNOTATION_KEYWORDS = new Set(['description', 'title', 'default', 'examples']);
const SCHEMA_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];
const ONE_OF_SIBLING_KEYWORDS = ['properties', 'required', 'additionalProperties', 'items', 'enum', 'const'];

/** Thrown when a schema falls outside the supported subset. */
export class UnsupportedSchemaError extends Error {
  constructor(violations) {
    super(`unsupported JSON schema: ${violations.join('; ')}`);
    this.name = 'UnsupportedSchemaError';
    this.violations = violations;
  }
}

/** Whether a realm-owned intrinsic prototype is backed by its native constructor. */
function hasIntrinsicConstructor(prototype, name) {
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'constructor');
  const constructor = descriptor?.value;
  if (typeof constructor !== 'function') return false;
  try {
    return constructor.name === name
      && constructor.prototype === prototype
      && Function.prototype.toString.call(constructor) === `function ${name}() { [native code] }`;
  } catch {
    return false;
  }
}

/** Whether a candidate is one realm's intrinsic `Object.prototype`. */
function isIntrinsicObjectPrototype(value) {
  return Object.getPrototypeOf(value) === null && hasIntrinsicConstructor(value, 'Object');
}

/** Realm-agnostic plain JSON record test, as in the shipped check. */
function isPlainRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  try {
    const prototype = Object.getPrototypeOf(value);
    return prototype === null
      || typeof prototype === 'object' && isIntrinsicObjectPrototype(prototype);
  } catch {
    return false;
  }
}

/** Whether an array uses one realm's intrinsic `Array.prototype`. */
function hasPlainArrayPrototype(value) {
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(prototype) || !hasIntrinsicConstructor(prototype, 'Array')) return false;
  const objectPrototype = Object.getPrototypeOf(prototype);
  return typeof objectPrototype === 'object'
    && objectPrototype !== null
    && isIntrinsicObjectPrototype(objectPrototype);
}

/** Return whether a record contains only own enumerable string keys. */
function hasOnlyEnumerableStringKeys(value) {
  try {
    return Reflect.ownKeys(value)
      .every(key => typeof key === 'string' && Object.prototype.propertyIsEnumerable.call(value, key));
  } catch {
    return false;
  }
}

/** Schema records whose keys survive JSON projection. */
function isJsonSchemaRecord(value) {
  return isPlainRecord(value) && hasOnlyEnumerableStringKeys(value);
}

/** Dense ordinary array with no JSON-invisible decorations. */
function isPlainArray(value) {
  if (!Array.isArray(value)) return false;
  try {
    if (!hasPlainArrayPrototype(value) || Reflect.ownKeys(value).length !== value.length + 1) return false;
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Lossless finite JSON data, matching the annotation boundary. */
export function isJsonValue(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0);
  if (typeof value !== 'object') return false;
  if (ancestors.has(value)) return false;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (!isPlainArray(value)) return false;
      return value.every(entry => isJsonValue(entry, ancestors));
    }
    if (!isPlainRecord(value)) return false;
    return Object.entries(value).every(([, entry]) => isJsonValue(entry, ancestors));
  } finally {
    ancestors.delete(value);
  }
}

/** Safely test the lossless JSON boundary when a getter may throw. */
function safelyIsJsonValue(value) {
  try {
    return isJsonValue(value);
  } catch {
    return false;
  }
}

function isScalarOfType(type, value) {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0);
    case 'integer':
      return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      return false;
  }
}

const ALLOWED_ON_TYPE = {
  properties: ['object'],
  required: ['object'],
  additionalProperties: ['object'],
  items: ['array'],
  enum: ['string', 'number', 'integer', 'boolean', 'null'],
  const: ['string', 'number', 'integer', 'boolean', 'null'],
};

function checkSchemaNode(root, rootPath, violations) {
  const seen = new Set();
  const tasks = [{ kind: 'enter', node: root, path: rootPath }];
  for (let task = tasks.pop(); task !== undefined; task = tasks.pop()) {
    if (task.kind === 'leave') {
      seen.delete(task.node);
      continue;
    }
    if (task.kind === 'one-of-tail') {
      for (const key of ONE_OF_SIBLING_KEYWORDS) {
        if (Object.hasOwn(task.node, key)) {
          violations.push(`${task.path}.${key} is not supported beside oneOf`);
        }
      }
      continue;
    }
    if (task.kind === 'object-tail') {
      const hasRequired = Object.hasOwn(task.node, 'required');
      if (hasRequired) {
        const required = task.node.required;
        if (!isPlainArray(required) || required.some(entry => typeof entry !== 'string')) {
          violations.push(`${task.path}.required must be an array of strings`);
        } else {
          for (const key of required) {
            if (!Object.hasOwn(task.properties, key)) {
              violations.push(`${task.path}.required names "${key}" which is not in properties`);
            }
          }
        }
      }
      if (Object.hasOwn(task.node, 'additionalProperties') && typeof task.node.additionalProperties !== 'boolean') {
        violations.push(`${task.path}.additionalProperties must be a boolean`);
      }
      continue;
    }

    const { node, path } = task;
    if (!isJsonSchemaRecord(node)) {
      violations.push(`${path} must be a schema object`);
      continue;
    }
    if (seen.has(node)) {
      violations.push(`${path} is circular`);
      continue;
    }
    seen.add(node);
    tasks.push({ kind: 'leave', node });

    for (const key of Object.keys(node)) {
      if (CONSTRAINT_KEYWORDS.has(key)) continue;
      if (ANNOTATION_KEYWORDS.has(key)) {
        if (!safelyIsJsonValue(node[key])) violations.push(`${path}.${key} annotation must be lossless JSON data`);
        continue;
      }
      violations.push(`${path}.${key} is not a supported keyword (subset: type/oneOf/properties/required/additionalProperties/items/enum/const + annotations)`);
    }
    if (Object.hasOwn(node, 'description') && typeof node.description !== 'string') {
      violations.push(`${path}.description must be a string`);
    }
    if (Object.hasOwn(node, 'title') && typeof node.title !== 'string') {
      violations.push(`${path}.title must be a string`);
    }

    const hasType = Object.hasOwn(node, 'type');
    const hasOneOf = Object.hasOwn(node, 'oneOf');
    if (hasType && hasOneOf) {
      violations.push(`${path} cannot declare both type and oneOf`);
      continue;
    }
    if (!hasType && !hasOneOf) {
      for (const key of ONE_OF_SIBLING_KEYWORDS) {
        if (Object.hasOwn(node, key)) violations.push(`${path}.${key} requires type or oneOf`);
      }
      continue;
    }

    if (hasOneOf) {
      tasks.push({ kind: 'one-of-tail', node, path });
      const oneOf = node.oneOf;
      if (!isPlainArray(oneOf) || oneOf.length < 2) {
        violations.push(`${path}.oneOf must be an array of at least two schemas`);
      } else {
        for (let index = oneOf.length - 1; index >= 0; index -= 1) {
          tasks.push({ kind: 'enter', node: oneOf[index], path: `${path}.oneOf[${index}]` });
        }
      }
      continue;
    }

    const type = node.type;
    if (typeof type !== 'string' || !SCHEMA_TYPES.includes(type)) {
      violations.push(Array.isArray(type)
        ? `${path}.type must be a single type string (type arrays are not supported)`
        : `${path}.type must be one of ${SCHEMA_TYPES.join('/')}`);
      continue;
    }
    for (const [key, types] of Object.entries(ALLOWED_ON_TYPE)) {
      if (Object.hasOwn(node, key) && !types.includes(type)) {
        violations.push(`${path}.${key} is not supported on type "${type}"`);
      }
    }

    if (type === 'object') {
      const properties = Object.hasOwn(node, 'properties') ? node.properties : {};
      tasks.push({ kind: 'object-tail', node, path, properties });
      if (Object.hasOwn(node, 'properties')) {
        if (!isJsonSchemaRecord(properties)) {
          violations.push(`${path}.properties must be an object of schemas`);
        } else {
          const entries = Object.entries(properties);
          for (let index = entries.length - 1; index >= 0; index -= 1) {
            const [key, child] = entries[index];
            tasks.push({ kind: 'enter', node: child, path: `${path}.properties.${key}` });
          }
        }
      }
    } else if (type === 'array') {
      if (Object.hasOwn(node, 'items')) tasks.push({ kind: 'enter', node: node.items, path: `${path}.items` });
    } else {
      const hasEnum = Object.hasOwn(node, 'enum');
      const allowed = node.enum;
      const enumValid = isPlainArray(allowed) && allowed.length > 0
        && allowed.every(entry => isScalarOfType(type, entry));
      if (hasEnum && !enumValid) violations.push(`${path}.enum must be a non-empty array of ${type} values`);
      if (Object.hasOwn(node, 'const')) {
        if (!isScalarOfType(type, node.const)) {
          violations.push(`${path}.const must be a ${type} value`);
        } else if (enumValid && !allowed.includes(node.const)) {
          violations.push(`${path}.const must be one of ${path}.enum when both are declared`);
        }
      }
    }
  }
}

/**
 * Assert that `schema` belongs to the host's supported JSON Schema subset.
 * Throws `UnsupportedSchemaError` listing every violation.
 */
export function assertSupportedJsonSchema(schema, path = 'parameters') {
  const violations = [];
  checkSchemaNode(schema, path, violations);
  if (violations.length > 0) throw new UnsupportedSchemaError(violations);
  return schema;
}