/**
 * IPC values cross as tagged JSON, so Electron's structured-clone types survive. The baked source
 * runs in the preload bootstrap and, through `new Function`, in main: one codec, never forked.
 */

/** An expression evaluating to `{ encode(value): string, decode(text): unknown }`. */
export const IPC_CODEC_SOURCE = `(function () {
  var KEY = '$bm';
  var hasOwn = Object.prototype.hasOwnProperty;
  // Captured at document start, so later code cannot swap a constructor the decoder calls.
  var VIEWS = {
    Int8Array: Int8Array, Uint8Array: Uint8Array, Uint8ClampedArray: Uint8ClampedArray,
    Int16Array: Int16Array, Uint16Array: Uint16Array, Int32Array: Int32Array,
    Uint32Array: Uint32Array, Float32Array: Float32Array, Float64Array: Float64Array,
    BigInt64Array: BigInt64Array, BigUint64Array: BigUint64Array, DataView: DataView
  };
  var ERRORS = {
    EvalError: EvalError, RangeError: RangeError, ReferenceError: ReferenceError,
    SyntaxError: SyntaxError, TypeError: TypeError, URIError: URIError
  };

  function kindOf(value) {
    return Object.prototype.toString.call(value).slice(8, -1);
  }
  function refuse(what) {
    return new TypeError('An object could not be cloned: IPC cannot carry ' + what);
  }
  // defineProperty, never assignment: a "__proto__" key must stay an own property.
  function put(target, key, value) {
    Object.defineProperty(target, key, { value: value, writable: true, enumerable: true, configurable: true });
  }
  function tag(name, value) {
    var out = {};
    out[KEY] = name;
    if (arguments.length > 1) {
      out.v = value;
    }
    return out;
  }
  function toBase64(bytes) {
    if (typeof bytes.toBase64 === 'function') {
      return bytes.toBase64();
    }
    var text = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(text);
  }
  function fromBase64(text) {
    if (typeof Uint8Array.fromBase64 === 'function') {
      return Uint8Array.fromBase64(text);
    }
    var binary = atob(text);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function pack(value, ancestors) {
    var type = typeof value;
    if (value === null || type === 'boolean' || type === 'string') {
      return value;
    }
    if (type === 'number') {
      if (value !== value || value === Infinity || value === -Infinity) {
        return tag('n', String(value));
      }
      return value === 0 && 1 / value < 0 ? tag('n', '-0') : value;
    }
    if (type === 'undefined') {
      return tag('u');
    }
    if (type === 'bigint') {
      return tag('b', String(value));
    }
    if (type !== 'object') {
      throw refuse('a ' + type);
    }
    var kind = kindOf(value);
    if (kind === 'Date') {
      return tag('D', pack(value.getTime(), ancestors));
    }
    if (kind === 'RegExp') {
      return tag('R', [value.source, value.flags]);
    }
    if (kind === 'ArrayBuffer') {
      return tag('A', toBase64(new Uint8Array(value)));
    }
    if (ArrayBuffer.isView(value)) {
      var view = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      return tag('T', [hasOwn.call(VIEWS, kind) ? kind : 'Uint8Array', toBase64(view)]);
    }
    if (kind === 'Error') {
      return tag('E', [String(value.name), String(value.message), String(value.stack || '')]);
    }
    if (kind === 'Promise' || kind === 'WeakMap' || kind === 'WeakSet' || kind === 'WeakRef') {
      throw refuse('a ' + kind);
    }
    if (ancestors.indexOf(value) !== -1) {
      throw refuse('a circular reference');
    }
    ancestors.push(value);
    try {
      return packContainer(value, kind, ancestors);
    } finally {
      ancestors.pop();
    }
  }

  function packContainer(value, kind, ancestors) {
    var out = [];
    if (kind === 'Map') {
      value.forEach(function (item, key) {
        out.push([pack(key, ancestors), pack(item, ancestors)]);
      });
      return tag('M', out);
    }
    if (kind === 'Set') {
      value.forEach(function (item) {
        out.push(pack(item, ancestors));
      });
      return tag('S', out);
    }
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i += 1) {
        out.push(pack(value[i], ancestors));
      }
      return out;
    }
    var keys = Object.keys(value);
    if (hasOwn.call(value, KEY)) {
      for (var j = 0; j < keys.length; j += 1) {
        out.push([keys[j], pack(value[keys[j]], ancestors)]);
      }
      return tag('o', out);
    }
    var object = {};
    for (var k = 0; k < keys.length; k += 1) {
      put(object, keys[k], pack(value[keys[k]], ancestors));
    }
    return object;
  }

  function unpack(value) {
    if (value === null || typeof value !== 'object') {
      return value;
    }
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i += 1) {
        value[i] = unpack(value[i]);
      }
      return value;
    }
    if (hasOwn.call(value, KEY)) {
      return revive(value[KEY], value.v);
    }
    var keys = Object.keys(value);
    for (var j = 0; j < keys.length; j += 1) {
      put(value, keys[j], unpack(value[keys[j]]));
    }
    return value;
  }

  function revive(name, v) {
    var out;
    var i;
    switch (name) {
      case 'u':
        return undefined;
      case 'n':
        return v === '-0' ? -0 : Number(v);
      case 'b':
        return BigInt(v);
      case 'D':
        return new Date(unpack(v));
      case 'R':
        return new RegExp(v[0], v[1]);
      case 'A':
        return fromBase64(v).buffer;
      case 'T':
        var View = hasOwn.call(VIEWS, v[0]) ? VIEWS[v[0]] : undefined;
        if (View === undefined) {
          throw new TypeError('IPC value names an unknown typed array: ' + v[0]);
        }
        var bytes = fromBase64(v[1]);
        return View === DataView
          ? new DataView(bytes.buffer)
          : new View(bytes.buffer, 0, bytes.byteLength / View.BYTES_PER_ELEMENT);
      case 'E':
        out = new (ERRORS[v[0]] || Error)(v[1]);
        if (out.name !== v[0]) {
          put(out, 'name', v[0]);
        }
        put(out, 'stack', v[2]);
        return out;
      case 'M':
        out = new Map();
        for (i = 0; i < v.length; i += 1) {
          out.set(unpack(v[i][0]), unpack(v[i][1]));
        }
        return out;
      case 'S':
        out = new Set();
        for (i = 0; i < v.length; i += 1) {
          out.add(unpack(v[i]));
        }
        return out;
      case 'o':
        out = {};
        for (i = 0; i < v.length; i += 1) {
          put(out, String(v[i][0]), unpack(v[i][1]));
        }
        return out;
      default:
        throw new TypeError('IPC value has an unknown tag: ' + name);
    }
  }

  return {
    encode: function (value) {
      return JSON.stringify(pack(value, []));
    },
    decode: function (text) {
      return unpack(JSON.parse(text));
    }
  };
})()`;

type IpcCodec = {
  readonly encode: (value: unknown) => string;
  readonly decode: (text: string) => unknown;
};

const codec = new Function(`return ${IPC_CODEC_SOURCE};`)() as IpcCodec;

/** Tagged-JSON text for `value`; throws a TypeError where structured clone would throw. */
export const encodeIpcValue = (value: unknown): string => codec.encode(value);

/** The value {@link encodeIpcValue} encoded; throws on malformed text or an unknown tag. */
export const decodeIpcValue = (text: string): unknown => codec.decode(text);
