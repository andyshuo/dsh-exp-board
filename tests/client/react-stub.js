/**
 * Tiny React stand-in for the client contract tests.
 *
 * `client.js` is plain `React.createElement` code that uses four hooks
 * (`useState`, `useEffect`, `useRef`, `useCallback`). This module implements
 * exactly those hooks plus a renderer that turns an element tree into plain
 * objects, runs effects after commit and re-renders dirty components.
 *
 * No DOM, no JSX, no dependency: the test walks the returned tree directly.
 * Refs stay `null` because there is no DOM to attach, which is safe here: the
 * only measuring code (`useEdgePaths`) already degrades on a missing ref.
 */

function sameDeps(previous, next) {
  if (!Array.isArray(previous) || !Array.isArray(next)) return false;
  if (previous.length !== next.length) return false;
  return previous.every((value, index) => Object.is(value, next[index]));
}

function isElement(value) {
  return Boolean(value) && typeof value === 'object' && typeof value.type !== 'undefined';
}

export function createReact() {
  let current = null;

  class Renderer {
    constructor() {
      this.api = {
        createElement: (type, props, ...children) => {
          const source = props || {};
          const { key, ...rest } = source;
          if (children.length === 1) rest.children = children[0];
          else if (children.length > 1) rest.children = children;
          return { type, key: key === undefined ? null : String(key), props: rest };
        },
        useState: (initial) => {
          const instance = requireInstance(current);
          const renderer = this;
          const index = instance.cursor++;
          let cell = instance.hooks[index];
          if (!cell) {
            cell = instance.hooks[index] = {
              kind: 'state',
              value: typeof initial === 'function' ? initial() : initial,
            };
          }
          const setState = (updater) => {
            const next = typeof updater === 'function' ? updater(cell.value) : updater;
            if (Object.is(next, cell.value)) return;
            cell.value = next;
            renderer.dirty = true;
          };
          return [cell.value, setState];
        },
        useEffect: (effect, deps) => {
          const instance = requireInstance(current);
          const index = instance.cursor++;
          let cell = instance.hooks[index];
          if (!cell || cell.kind !== 'effect') {
            cell = instance.hooks[index] = { kind: 'effect', deps: null, cleanup: null, hasRun: false };
          }
          const nextDeps = deps === undefined ? null : Array.from(deps);
          const changed = !cell.hasRun || nextDeps === null || !sameDeps(cell.deps, nextDeps);
          if (!changed) return;
          cell.hasRun = true;
          cell.deps = nextDeps;
          this.effectQueue.push({ cell, effect });
        },
        useRef: (initial) => {
          const instance = requireInstance(current);
          const index = instance.cursor++;
          let cell = instance.hooks[index];
          if (!cell || cell.kind !== 'ref') {
            cell = instance.hooks[index] = { kind: 'ref', current: initial };
          }
          return cell;
        },
        useCallback: (fn, deps) => {
          const instance = requireInstance(current);
          const index = instance.cursor++;
          const nextDeps = deps === undefined ? null : Array.from(deps);
          let cell = instance.hooks[index];
          if (!cell || cell.kind !== 'callback') {
            cell = instance.hooks[index] = { kind: 'callback', deps: nextDeps, fn };
            return cell.fn;
          }
          if (nextDeps === null || !sameDeps(cell.deps, nextDeps)) {
            cell.deps = nextDeps;
            cell.fn = fn;
          }
          return cell.fn;
        },
      };
      this.instances = new Map();
      this.effectQueue = [];
      this.dirty = false;
      this.rootElement = null;
      this.tree = null;
    }

    /** Render the root element; re-render immediately while state is dirty. */
    render(element) {
      if (element !== undefined) this.rootElement = element;
      this.effectQueue = [];
      this.dirty = false;
      this.tree = this.renderNode(this.rootElement, 'root');
      this.runEffects();
      let guard = 0;
      while (this.dirty) {
        guard += 1;
        if (guard > 25) throw new Error('client render did not settle');
        this.dirty = false;
        this.effectQueue = [];
        this.tree = this.renderNode(this.rootElement, 'root');
        this.runEffects();
      }
      return this.tree;
    }

    /** Re-render after an event handler state change. */
    flush() {
      return this.render();
    }

    /**
     * Wait for async effects (the initial fetch) to land, then re-render until
     * the tree is stable. Bounded so a broken effect cannot hang the suite.
     */
    async settle() {
      for (let round = 0; round < 12; round += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        if (!this.dirty) return this.tree;
        this.render();
      }
      throw new Error('client render never settled');
    }

    /** Run every pending effect after commit, cleaning up a re-run effect first. */
    runEffects() {
      const queue = this.effectQueue;
      this.effectQueue = [];
      queue.forEach(({ cell, effect }) => {
        if (typeof cell.cleanup === 'function') {
          try {
            cell.cleanup();
          } catch (error) {
            /* a test tree has no DOM to tear down; ignore hostile cleanups */
          }
        }
        cell.cleanup = null;
        const cleanup = effect();
        cell.cleanup = typeof cleanup === 'function' ? cleanup : null;
      });
    }

    /** Run every stored cleanup so poll timers do not outlive the test. */
    unmount() {
      this.instances.forEach((instance) => {
        instance.hooks.forEach((cell) => {
          if (cell && cell.kind === 'effect' && typeof cell.cleanup === 'function') {
            try {
              cell.cleanup();
            } catch (error) {
              /* nothing to clean when there is no DOM */
            }
          }
          if (cell) cell.cleanup = null;
        });
      });
      this.instances.clear();
      this.dirty = false;
    }

    instanceOf(path) {
      let instance = this.instances.get(path);
      if (!instance) {
        instance = { path, hooks: [], cursor: 0 };
        this.instances.set(path, instance);
      }
      return instance;
    }

    renderNode(element, path) {
      if (element === null || element === undefined || typeof element === 'boolean') return null;
      if (typeof element === 'string' || typeof element === 'number') {
        return { type: '#text', props: {}, text: String(element) };
      }
      if (Array.isArray(element)) {
        const rendered = [];
        element.forEach((child, index) => {
          const node = this.renderNode(child, `${path}/i:${index}`);
          if (node) rendered.push(node);
        });
        return rendered.length === 1 ? rendered[0] : rendered;
      }
      if (!isElement(element)) {
        throw new Error(`cannot render ${String(element)}`);
      }

      if (typeof element.type === 'function') {
        const instance = this.instanceOf(path);
        const parent = current;
        current = instance;
        instance.cursor = 0;
        let output;
        try {
          output = element.type(element.props);
        } finally {
          current = parent;
        }
        return this.renderNode(output, `${path}/out`);
      }

      const props = { ...element.props };
      props.children = this.renderChildren(props.children, path);
      return { type: element.type, key: element.key, props, path };
    }

    renderChildren(children, parentPath) {
      const flat = [];
      const collect = (value) => {
        if (Array.isArray(value)) {
          value.forEach(collect);
          return;
        }
        if (value === null || value === undefined || typeof value === 'boolean') return;
        flat.push(value);
      };
      collect(children);
      const rendered = [];
      flat.forEach((child, index) => {
        const key = isElement(child) && child.key !== null ? `k:${child.key}` : `i:${index}`;
        const node = this.renderNode(child, `${parentPath}/${key}`);
        if (node) rendered.push(node);
      });
      return rendered;
    }
  }

  function requireInstance(instance) {
    if (!instance) throw new Error('a React hook was called outside a component render');
    return instance;
  }

  const renderer = new Renderer();
  return { React: renderer.api, renderer };
}