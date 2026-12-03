import { IPC_CODEC_SOURCE } from '../common/ipc-codec';
import { IPC_HANDLER_NAME } from '../common/wire-names';

/**
 * `globalThis.__bunmaska`, the document-start bridge `ipcRenderer` and `contextBridge` build on.
 * Plain-JS text, never a stringified TS function, so no transpiler rewrites what is injected.
 */

const BOOTSTRAP_SOURCE = `(function () {
  var g = globalThis;
  var handlers = g.webkit && g.webkit.messageHandlers;
  var channel = (handlers && handlers[${JSON.stringify(IPC_HANDLER_NAME)}]) || null;
  var codec = ${IPC_CODEC_SOURCE};

  // Read as it sends, in this world: main's senderFrame, which the page cannot forge.
  function post(envelope) {
    var at = g.location;
    if (at) {
      envelope.frame = { url: String(at.href), origin: String(at.origin) };
    }
    var text = codec.encode(envelope);
    if (channel) {
      channel.postMessage(text);
    }
  }

  var nextId = Math.floor(Math.random() * 0x1fffffffffff) + 1; // ponytail: random base per document; envelope nonce if replies still cross
  var pending = new Map();
  var listeners = new Map();

  // Main drops an envelope without a string channel, so an invoke would never settle.
  function requireChannel(ch) {
    if (typeof ch !== 'string') {
      throw new TypeError('IPC channel must be a string, got ' + typeof ch);
    }
  }

  var bunmaska = {
    send: function (ch) {
      requireChannel(ch);
      var args = Array.prototype.slice.call(arguments, 1);
      post({ kind: 'send', channel: ch, args: args });
    },
    invoke: function (ch) {
      var args = Array.prototype.slice.call(arguments, 1);
      var id = nextId;
      nextId += 1;
      return new Promise(function (resolve, reject) {
        requireChannel(ch);
        post({ kind: 'invoke', id: id, channel: ch, args: args });
        pending.set(id, { channel: ch, resolve: resolve, reject: reject });
      });
    },
    on: function (ch, listener) {
      var list = listeners.get(ch) || [];
      list.push({ fn: listener, once: false });
      listeners.set(ch, list);
    },
    once: function (ch, listener) {
      var list = listeners.get(ch) || [];
      list.push({ fn: listener, once: true });
      listeners.set(ch, list);
    },
    removeListener: function (ch, listener) {
      var list = listeners.get(ch);
      if (!list) {
        return;
      }
      for (var i = 0; i < list.length; i += 1) {
        if (list[i].fn === listener) {
          list.splice(i, 1);
          return;
        }
      }
    },
    removeAllListeners: function (ch) {
      if (ch === undefined) {
        listeners.clear();
      } else {
        listeners.delete(ch);
      }
    },
    _dispatch: function (raw) {
      var env = codec.decode(raw);
      if (env.kind === 'reply' && typeof env.id === 'number') {
        var slot = pending.get(env.id);
        if (slot) {
          pending.delete(env.id);
          if (env.ok === true) {
            slot.resolve(env.result);
          } else {
            slot.reject(new Error("Error invoking remote method '" + slot.channel + "': " + env.error));
          }
        }
        return;
      }
      if (env.kind === 'send' && typeof env.channel === 'string') {
        var live = listeners.get(env.channel) || [];
        // Snapshot so listeners added during dispatch are not invoked this round.
        var snapshot = live.slice();
        var args = env.args || [];
        for (var i = 0; i < snapshot.length; i += 1) {
          var record = snapshot[i];
          var current = listeners.get(env.channel) || [];
          // Skip records removed earlier in this same dispatch.
          if (current.indexOf(record) === -1) {
            continue;
          }
          // Remove a once BEFORE firing so a re-entrant dispatch cannot fire it twice.
          if (record.once) {
            current.splice(current.indexOf(record), 1);
          }
          record.fn.apply(null, args);
        }
      }
    },
  };

  g.__bunmaska = bunmaska;
})();`;

export const generatePreloadBootstrap = (): string => BOOTSTRAP_SOURCE;
