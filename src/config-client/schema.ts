declare const VALUE: unique symbol;
declare const KEYS: unique symbol;

/** Whether a field must be configured, may be absent, or falls back to a default. */
export type ConfigPresence = 'required' | 'optional' | 'default';

export type ConfigNodeKind = 'string' | 'integer' | 'number' | 'boolean' | 'enum' | 'list' | 'record' | 'object';

/** A node of a configuration schema. `V` is the bound value type and only exists for type checking. */
export interface ConfigNode<V = unknown, P extends ConfigPresence = ConfigPresence> {
  readonly kind: ConfigNodeKind;
  readonly presence: P;
  readonly default?: unknown;
  readonly [VALUE]: V;
}

export interface ConfigScalarNode<V, P extends ConfigPresence = ConfigPresence> extends ConfigNode<V, P> {
  readonly kind: 'string' | 'integer' | 'number' | 'boolean' | 'enum';
  readonly min?: number;
  readonly max?: number;
  readonly nonEmpty?: boolean;
  readonly values?: readonly string[];
}

export interface ConfigListNode<I extends ConfigNode, P extends ConfigPresence = ConfigPresence>
  extends ConfigNode<ConfigValueOf<I>[], P> {
  readonly kind: 'list';
  readonly item: I;
}

export interface ConfigRecordNode<I extends ConfigNode, P extends ConfigPresence = ConfigPresence>
  extends ConfigNode<Record<string, ConfigValueOf<I>>, P> {
  readonly kind: 'record';
  readonly item: I;
}

export type ConfigShape = { readonly [field: string]: ConfigNode };

export interface ConfigObjectNode<
  S extends ConfigShape, P extends ConfigPresence = ConfigPresence, V = InferShape<S>, K extends PropertyKey = keyof S,
> extends ConfigNode<V, P> {
  readonly kind: 'object';
  readonly shape: S;
  /** Field names, kept apart from the shape so that an extra field fails to compile. */
  readonly [KEYS]: K;
}

/** Schema accepted by bind(): an object node. */
export type ConfigObjectSchema<V = unknown> = ConfigObjectNode<any, ConfigPresence, V, PropertyKey>;

export type ConfigValueOf<N> = N extends ConfigNode<infer V, any> ? V : never;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

type OptionalFields<S extends ConfigShape> = { [K in keyof S]: S[K]['presence'] extends 'optional' ? K : never }[keyof S];

type InferShape<S extends ConfigShape> = Simplify<
  { -readonly [K in Exclude<keyof S, OptionalFields<S>>]: ConfigValueOf<S[K]> }
  & { -readonly [K in OptionalFields<S>]?: ConfigValueOf<S[K]> }
>;

/** Type of the object bind() returns for a schema. */
export type InferConfig<S> = ConfigValueOf<S>;

type NodeFor<X> = undefined extends X
  ? NodeOf<Exclude<X, undefined>, 'optional' | 'default'>
  : NodeOf<X, 'required' | 'default'>;

type NodeOf<X, P extends ConfigPresence> =
  [X] extends [readonly (infer E)[]] ? ConfigListNode<NodeOf<E, ConfigPresence>, P>
    : [X] extends [string | number | boolean] ? ConfigScalarNode<X, P>
      : [X] extends [object] ? string extends keyof X
        ? ConfigRecordNode<NodeOf<X[string & keyof X], ConfigPresence>, P>
        : ConfigObjectNode<SchemaShape<X>, P, X, keyof X>
        : never;

type SchemaShape<T> = { readonly [K in keyof T]-?: NodeFor<T[K]> };

/**
 * Schema that must describe exactly the fields of `T`: a missing or extra field,
 * a node of another type, or a required field declared optional fails to compile.
 */
export type ConfigSchema<T extends object> = ConfigObjectNode<SchemaShape<T>, 'required', T, keyof T>;

type Presence<O> = O extends { default: any } ? 'default' : O extends { optional: true } ? 'optional' : 'required';

interface PresenceOptions<T> {
  /** Value used when no source configures the field. */
  default?: T;
  /** Leave the field out of the result when no source configures it. */
  optional?: boolean;
}

export interface StringOptions extends PresenceOptions<string> {
  /** Treat an empty or blank string as not configured. */
  nonEmpty?: boolean;
}

export interface NumberOptions extends PresenceOptions<number> {
  min?: number;
  max?: number;
}

function node<N>(properties: Record<string, unknown>): N {
  const presence = Object.hasOwn(properties, 'default') && properties.default !== undefined
    ? 'default' : properties.optional === true ? 'optional' : 'required';
  const result = Object.fromEntries(Object.entries(properties).filter(([key, value]) => key !== 'optional' && value !== undefined));
  return Object.freeze({ ...result, presence }) as N;
}

function freezeDefault<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) freezeDefault(item);
    Object.freeze(value);
  }
  return value;
}

function scalar<V>(kind: ConfigScalarNode<V>['kind'], options: object | undefined, extra: object = {}) {
  const value = { ...options } as Record<string, unknown>;
  if ('default' in value) value.default = freezeDefault(structuredClone(value.default));
  return node<ConfigScalarNode<V, any>>({ kind, ...value, ...extra });
}

/** Builders for configuration schemas used by bind(). */
export const cfg = Object.freeze({
  string<const O extends StringOptions = {}>(options?: O): ConfigScalarNode<string, Presence<O>> {
    return scalar('string', options);
  },
  integer<const O extends NumberOptions = {}>(options?: O): ConfigScalarNode<number, Presence<O>> {
    return scalar('integer', options);
  },
  number<const O extends NumberOptions = {}>(options?: O): ConfigScalarNode<number, Presence<O>> {
    return scalar('number', options);
  },
  boolean<const O extends PresenceOptions<boolean> = {}>(options?: O): ConfigScalarNode<boolean, Presence<O>> {
    return scalar('boolean', options);
  },
  enumOf<const V extends readonly [string, ...string[]], const O extends PresenceOptions<V[number]> = {}>(
    values: V, options?: O,
  ): ConfigScalarNode<V[number], Presence<O>> {
    return scalar('enum', options, { values: Object.freeze([...values]) });
  },
  list<I extends ConfigNode, const O extends PresenceOptions<ConfigValueOf<I>[]> = {}>(
    item: I, options?: O,
  ): ConfigListNode<I, Presence<O>> {
    const value = { ...options } as Record<string, unknown>;
    if ('default' in value) value.default = freezeDefault(structuredClone(value.default));
    return node({ kind: 'list', item, ...value });
  },
  record<I extends ConfigNode, const O extends PresenceOptions<Record<string, ConfigValueOf<I>>> = {}>(
    item: I, options?: O,
  ): ConfigRecordNode<I, Presence<O>> {
    const value = { ...options } as Record<string, unknown>;
    if ('default' in value) value.default = freezeDefault(structuredClone(value.default));
    return node({ kind: 'record', item, ...value });
  },
  object<const S extends ConfigShape, const O extends { optional?: boolean } = {}>(
    shape: S, options?: O,
  ): ConfigObjectNode<S, O extends { optional: true } ? 'optional' : 'required'> {
    return node({ kind: 'object', shape: Object.freeze({ ...shape }), optional: options?.optional });
  },
});
