import { IPC_CODEC_SOURCE } from '../../common/ipc-codec';

/**
 * The protocol both worlds run, as statements for a world script's IIFE that binds `doc`, `CE`
 * and `onOther(message)`. Messages are JSON text, so no object crosses between the worlds:
 * functions and promises travel as ids into the sending world's own registries.
 */
export const crossWorldEndpointSource = (inbound: string, outbound: string): string => `
  var codec = ${IPC_CODEC_SOURCE};
  var NativePromise = Promise;
  var nextId = 1;
  var shared = new Map();
  var promises = new Map();
  var waiting = new Map();
  var replies = new Map();
  var hooks = { share: share, adopt: adopt };
  // A proxy this world collects tells the other world to drop the function it stood for.
  var collected =
    typeof FinalizationRegistry === 'function'
      ? new FinalizationRegistry(function (id) {
          post({ t: 'release', id: id });
        })
      : null;

  function post(message) {
    doc.dispatchEvent(new CE(${JSON.stringify(outbound)}, { detail: JSON.stringify(message) }));
  }

  function takeId() {
    var id = nextId;
    nextId += 1;
    return id;
  }

  // As Electron's bridge: a thrown non-Error crosses as an Error carrying its message.
  function asError(error) {
    if (Object.prototype.toString.call(error) === '[object Error]') {
      return error;
    }
    var isObject = error !== null && typeof error === 'object';
    var copy = new Error(isObject && typeof error.message === 'string' ? error.message : String(error));
    if (isObject && typeof error.name === 'string') {
      copy.name = error.name;
    }
    return copy;
  }

  function share(value, parent) {
    var id = takeId();
    if (typeof value === 'function') {
      shared.set(id, { fn: value, self: parent });
      return id;
    }
    var record = { done: null, watched: false };
    promises.set(id, record);
    value.then(
      function (result) {
        settle(id, record, { ok: true, value: result });
      },
      function (error) {
        settle(id, record, { ok: false, value: error });
      }
    );
    return id;
  }

  function settle(id, record, done) {
    record.done = done;
    if (record.watched) {
      flush(id, record);
    }
  }

  // Sent only once the other world adopted the promise, so a replayed announce never misses it.
  function flush(id, record) {
    promises.delete(id);
    var message = { t: 'settle', id: id, ok: record.done.ok, value: undefined };
    try {
      message.value = codec.pack(record.done.value, hooks);
    } catch (error) {
      message.ok = false;
      message.value = codec.pack(asError(error), hooks);
    }
    post(message);
  }

  function adopt(kind, id) {
    if (typeof id !== 'number') {
      throw new TypeError('contextBridge: a malformed reference');
    }
    if (kind === 'P') {
      var promise = new NativePromise(function (resolve, reject) {
        waiting.set(id, { resolve: resolve, reject: reject });
      });
      post({ t: 'watch', id: id });
      return promise;
    }
    var proxy = function () {
      return invoke(id, arguments);
    };
    if (collected) {
      collected.register(proxy, id);
    }
    return proxy;
  }

  // dispatchEvent runs every listener before it returns, so the reply is in by then.
  function invoke(fn, args) {
    var trees = [];
    for (var i = 0; i < args.length; i += 1) {
      trees.push(codec.pack(args[i], hooks));
    }
    var id = takeId();
    var reply;
    replies.set(id, null);
    try {
      post({ t: 'call', id: id, fn: fn, args: trees });
      reply = replies.get(id);
    } finally {
      replies.delete(id);
    }
    if (!reply) {
      throw new Error('contextBridge: the other world did not answer the call');
    }
    var value = codec.unpack(reply.value, hooks);
    if (reply.ok === true) {
      return value;
    }
    throw value;
  }

  function answer(message) {
    var reply = { t: 'reply', id: message.id, ok: false, value: undefined };
    var result;
    try {
      var entry = shared.get(message.fn);
      if (!entry) {
        throw new Error('contextBridge: that function was never shared or is released');
      }
      var trees = Array.isArray(message.args) ? message.args : [];
      var args = [];
      for (var i = 0; i < trees.length; i += 1) {
        args.push(codec.unpack(trees[i], hooks));
      }
      result = entry.fn.apply(entry.self, args);
      reply.ok = true;
    } catch (error) {
      result = asError(error);
    }
    try {
      reply.value = codec.pack(result, hooks);
    } catch (error) {
      reply.ok = false;
      reply.value = codec.pack(asError(error), hooks);
    }
    post(reply);
  }

  function watch(id) {
    var record = promises.get(id);
    if (record && !record.watched) {
      record.watched = true;
      if (record.done) {
        flush(id, record);
      }
    }
  }

  function receiveSettle(message) {
    var slot = waiting.get(message.id);
    if (!slot) {
      return;
    }
    waiting.delete(message.id);
    var value;
    try {
      value = codec.unpack(message.value, hooks);
    } catch (error) {
      slot.reject(error);
      return;
    }
    if (message.ok === true) {
      slot.resolve(value);
    } else {
      slot.reject(value);
    }
  }

  function receive(message) {
    switch (message.t) {
      case 'call':
        answer(message);
        return;
      case 'reply':
        if (replies.get(message.id) === null) {
          replies.set(message.id, message);
        }
        return;
      case 'watch':
        watch(message.id);
        return;
      case 'settle':
        receiveSettle(message);
        return;
      case 'release':
        shared.delete(message.id);
        return;
      default:
        onOther(message);
    }
  }

  doc.addEventListener(${JSON.stringify(inbound)}, function (event) {
    var message = null;
    try {
      message = typeof event.detail === 'string' ? JSON.parse(event.detail) : null;
    } catch (error) {
      return;
    }
    if (message !== null && typeof message === 'object') {
      receive(message);
    }
  });
`;
