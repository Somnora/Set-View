// A stand-in App for the action tables (menuActions.ts, contextActions.ts):
// any property read returns another recorder, any call or assignment is logged
// by its path ("cams.stepActiveFocal", "set alignment.scope"). `fixed` pins the
// values an action branches on (interactionMode, selectedActorId, ...), so the
// branch that does the work is the one taken.

export interface Recording {
  host: unknown;
  /** Calls and assignments, in order: "path(args)" or "set path". */
  log: string[];
}

export function recordingHost(fixed: Record<string, unknown> = {}): Recording {
  const log: string[] = [];
  const make = (path: string): unknown => {
    const target = function () {};
    return new Proxy(target, {
      get(_t, prop) {
        if (prop === Symbol.toPrimitive) return (hint: string) => (hint === 'string' ? '' : 0);
        if (prop === Symbol.iterator) return function* () {};
        if (typeof prop === 'symbol') return undefined;
        // Not a thenable: an awaited recorder would never settle.
        if (prop === 'then' && path === '') return undefined;
        const p = path ? `${path}.${prop}` : prop;
        if (Object.prototype.hasOwnProperty.call(fixed, p)) return fixed[p];
        return make(p);
      },
      set(_t, prop, value) {
        const p = path ? `${path}.${String(prop)}` : String(prop);
        log.push(`set ${p}`);
        fixed[p] = value;
        return true;
      },
      apply(_t, _this, args) {
        log.push(`${path}(${args.length})`);
        return make(`${path}()`);
      },
      ownKeys() {
        return ['prototype'];
      },
      getOwnPropertyDescriptor(t, prop) {
        return Reflect.getOwnPropertyDescriptor(t, prop);
      },
    });
  };
  return { host: make(''), log };
}
