import { FFIType, type Pointer } from 'bun:ffi';
import { UnsupportedPlatformError } from '../../../common/errors';
import { currentPlatform } from '../../../common/platform';
import { cstr } from '../cstr';
import { dlopenLinux } from './glib-ffi';

/**
 * Every variadic attribute list is pinned to one name/value pair and its trailing NULL. A NULL
 * name ends the list early: that is how the zero-attribute legacy schema is called.
 */

const LIBSECRET_PATH = 'libsecret-1.so.0';
/** Per-app items. Not the legacy name: a zero-attribute lookup matches every item of its schema. */
const APP_SCHEMA_NAME = 'dev.bunmaska.safeStorage.app';
/** The one zero-attribute item every alpha build shared. */
const LEGACY_SCHEMA_NAME = 'dev.bunmaska.safeStorage';
/** Tags the secret with the schema name, so a zero-attribute lookup still finds it. */
const SECRET_SCHEMA_NONE = 0;

/** `SECRET_SCHEMA_ATTRIBUTE_STRING`. */
export const SECRET_SCHEMA_ATTRIBUTE_STRING = 0;
/** The app schema's one attribute; its value is `app.getName()`. */
export const APP_ATTRIBUTE = 'application';
/** `SECRET_SEARCH_NONE`: at most one item, locked or not, with no unlock prompt and no secret load. */
export const SECRET_SEARCH_NONE = 0;

export const LIBSECRET_FFI_SYMBOLS = {
  // (name, flags, attr_name|NULL, attr_type, NULL) -> SecretSchema* (transfer-full).
  secret_schema_new: {
    args: [FFIType.cstring, FFIType.i32, FFIType.cstring, FFIType.i32, FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (schema, collection|null, label, password, cancellable|null, error|null, attr|NULL, value, NULL)
  secret_password_store_sync: {
    args: [
      FFIType.pointer,
      FFIType.cstring,
      FFIType.cstring,
      FFIType.cstring,
      FFIType.pointer,
      FFIType.pointer,
      FFIType.cstring,
      FFIType.cstring,
      FFIType.pointer,
    ],
    returns: FFIType.i32,
  },
  // (schema, cancellable|null, error|null, attr|NULL, value, NULL) -> gchar*. NULL with no
  //  GError is "absent" AND a dismissed unlock prompt: only a search can tell them apart.
  secret_password_lookup_sync: {
    args: [
      FFIType.pointer,
      FFIType.pointer,
      FFIType.pointer,
      FFIType.cstring,
      FFIType.cstring,
      FFIType.pointer,
    ],
    returns: FFIType.pointer,
  },
  // (schema, flags, cancellable|null, error|null, attr|NULL, value, NULL) -> GList* of SecretItem*
  //  (transfer-full: g_object_unref each, then g_list_free). libsecret 0.19+.
  secret_password_search_sync: {
    args: [
      FFIType.pointer,
      FFIType.i32,
      FFIType.pointer,
      FFIType.pointer,
      FFIType.cstring,
      FFIType.cstring,
      FFIType.pointer,
    ],
    returns: FFIType.pointer,
  },
  // (password) -> void; frees a transfer-full gchar* from lookup.
  secret_password_free: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
} as const;

export type SchemaKind = 'app' | 'legacy';

const cache: {
  ffi: ReturnType<typeof dlopenLinux<typeof LIBSECRET_FFI_SYMBOLS>> | undefined;
  schemas: Map<SchemaKind, Pointer>;
} = { ffi: undefined, schemas: new Map() };

const requireLinux = (): void => {
  const platform = currentPlatform();
  if (platform !== 'linux') {
    throw new UnsupportedPlatformError(
      `libsecret is only supported on Linux; current platform is ${platform}`,
    );
  }
};

export const loadLibsecretFFI = () => {
  requireLinux();
  if (cache.ffi) {
    return cache.ffi;
  }
  const ffi = dlopenLinux(LIBSECRET_PATH, LIBSECRET_FFI_SYMBOLS);
  cache.ffi = ffi;
  return ffi;
};

/** The per-app or the legacy zero-attribute `SecretSchema*`, built once and kept forever. */
export const secretSchema = (kind: SchemaKind): Pointer => {
  const cached = cache.schemas.get(kind);
  if (cached !== undefined) {
    return cached;
  }
  const schema = loadLibsecretFFI().symbols.secret_schema_new(
    cstr(kind === 'app' ? APP_SCHEMA_NAME : LEGACY_SCHEMA_NAME),
    SECRET_SCHEMA_NONE,
    kind === 'app' ? cstr(APP_ATTRIBUTE) : null,
    SECRET_SCHEMA_ATTRIBUTE_STRING,
    null,
  );
  if (schema === null) {
    throw new Error('safeStorage: secret_schema_new() returned null');
  }
  cache.schemas.set(kind, schema);
  return schema;
};
