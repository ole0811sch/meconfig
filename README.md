# Meconfig

There are two types of file parsed by meconfig: config models and config
instances. Currently, the only model is `config-model.yaml`. The model declares
which options and "profiles" exist; the instance define the profiles and
options. Profiles allow using and defining different configs at the same time
and in the same file; this is used in particular for distinguishing the configs
for development, production and test mode.

To compile `config.yaml`, simply run

```sh
meconfig
```

without arguments.

To compile a different config file, run

```sh
meconfig some-other-config.yaml
```

## Config files

Config files are written in yaml. In order to get some editor capabilities,
declare the JSON-schema by setting the first line to

```yaml
$schema: "./node_modules/meconfig/schemas/config-schema.json"
```

Define a mapping under the `profile` key on the root mapping to define profiles.

```yaml
profiles:
  development:
    ...
```

Define a mapping under the `options` key on a profile to set options:

```yaml
profiles:
  development:
    options:
      PORT: 3000
      LOG_LEVEL_SAMPLING_RATES:
        fatal: 1
        error: 1
        warn: 0.8
      TZ: Europe/Berlin
      ...
```

If VS Code reports errors due to the JSON schema (in particular for the model),
try to compile; meconfig can sometimes give more specific error messages.

### Extending other profiles

You can extend other profiles by specifying them as an array under `extends`:

```yaml
profiles:
  profileA:
    options:
      FOO: 3000
      BAR: something
  profileB:
    extends:
      - profileA
    options:
      BAR: else
```

`profileB` would have `FOO == 3000` and `BAR == "else"`. You can also specify a
profile from another file:

```yaml
profiles:
  development:
    extends:
      - [./development-config.yaml, development]
```

When extending multiple profiles, the profiles are ordered by descending
priority:

```yaml
profiles:
  profileA:
      FOO: something
  profileB:
      FOO: else
  profileC:
    extends:
      - profileA
      - profileB
    # FOO is set to "something"
```

### Mixins

By default, meconfig checks and compiles all profiles in its input config file.
However, if you have a set of options you want to overwrite in multiple
profiles, it is convenient to bundle them in their own profile and have the
other profiles extend it. Specifying `mixin: true` on a profile ensures:

  - No error is emitted for options missing on the profile.
  - The `requires` constraints are not evaluated for this profile.
  - No files for this profile are emitted (unless specified via CLI).
  - No warning is emitted if this profile isn't declared in the model.

```yaml
profiles:
  # (will not be emitted)
  enable_https:
    mixin: true
    options:
      HTTPS_ENABLED: true
      TLS_KEY_PATH: /run/secrets/tls_key
  development:
    extends:
      - mixin
      - [./development-config.yaml, development]
```

## Model files

Model files declare which profiles and options exist, which types are accepted
by which options, which options are optional, defines defaults for options and
provides further information for the compilation. For some reason you can also
declare [constraints](#require-constraints) on options and profiles, allowing
to define relationships between options and between profiles.

Use the following as the first line for editing support:

```yaml
$schema: "./node_modules/meconfig/schemas/config-model-schema.json"
```

Options are declared on the object under `options` on the root object. They can
and should have a description, as well as a type and default. The possible
types are `"array"`, `"boolean"`, `"integer"`, `"null"`, `"number"`,
`"object"`, `"string"`.

If the default is specified, the type can be omitted. If the default is an
integer, the type is inferred as `integer`. To avoid accidentally declaring an
option as having type `integer` instead of `number`, the type `number` must be
specified for if the default is a non-integer number. Types can also be a type
union, expressed by an array of types.

Options can also be optional, meaning that they don't need to be set.

```yaml
options:
  FOO:
    type: string
    default: something
    description: This is a description.
    optional: true
  BAR:
    default: 10
    # inferred: `type: integer`
  BAZ:
    default: 3.1
    # error: `Missing property "type"`
  QUUX:
    type: [string, boolean]
    default: true
```

### Targets

A target corresponds to a specific way variables can be consumed by the system.
By default, each combination of profile and target is compiled. You can restrict
the set of targets for which a profile will be compiled using the
[`restrictTargetsTo`](#restricttargetsto) key.

Targets are defined under the `target` key of the root object.
A target defines how profiles should be compiled for this target, which can be
done by setting `kind` to one of the following values:
- `dotenv`: A .env file is generated with the syntax of the npm `dotenv`
  package
- `compose-dotenv`: A .env file is generated with the syntax of docker-compose
- `postgres`: An SQL-script is generated that defines constant functions
  returning the value of the option.
  
> Note: The syntax for `dotenv` doesn't allow for all strings to be represented.
> In that case an error will be emitted.
  
The targets for which an option should be included can be set by the `target`
and `targets` keys. `target` specifies a single target string, whereas
`targets` specifies an array of targets. If neither is specified, targets
defaults to the set of all targets which have `isDefault` set to true.
Additionally, if neither is specified and a `pgType` is specified, then if
there is a unique target of kind `postgres`, then it is also added as a target
for that option, and otherwise, if there are no or multiple `postgres`, an
error is emitted. If the targets are specified, then they must include a
`postgres` target if and only if `pgType` is specified.

Targets can also have a description under the key `description`.

```yaml
options:
  FOO:
    type: string
    target: api
  BAR:
    type: string
    targets: [api, compose]
  BAZ:
    type: string
    # set by default: `target: api`
  QUUX:
    type: string
    pgType: text
    # set by default: `targets: [api, pg]`
  INVALID1:
    type: string
    pgType: text
    target: api
    # error, missing target pg
  INVALID2:
    type: string
    target: pg
    # error, missing pgType
targets:
  api:
    kind: dotenv
    isDefault: true
  compose:
    kind: compose-dotenv
  pg:
    kind: postgres
    description: This is not a description.
```

### Profiles

Profiles allow giving names to different configurations. In the model under
`profiles` you can declare profiles. If a configurations contains a non-mixin
profile that isn't declared in the model, a warning will be issued.

#### `restrictTargetsTo`

Additionally, you can specify selection of targets that will be emitted for a
declared profile. By default, all are emitted.

```yaml
options:
  ...
profiles:
  development_cron:
    restrictTargetsTo: [api]
targets:
  api:
    ...
```

### `require` constraints

Both options and profiles can have constraints, which are defined as string
under the `require` key. The constraints are specified in a language that is a
superset of JSON and (mostly) a subset of JavaScript. It supports the operators
`&&`, `||`, `!`, `==`, `!=` and `=>`. `&&`, `||` and `!` work exactly like the
JavaScript operators; `==` and `!=` work like JavaScript `===` and `!==`.
`A => B` is a shorthand for `!A || B`. 

For constraints defined on options, one can refer to the value of an option
using the name of the option. If the option is defined, the value is simply the
one that the yaml specifies. Undefined (optional) options receive `undefined`.

For constraints defined on profiles, one can refer to the whether a profile is
defined in the config file using the name of the option, which is a boolean.

`~` can be used to refer to the option or profile the constraint is defined on.

```yaml
options:
  FOO:
    type: string
    require: "~ => BAR == { [BAZ]: 0.5 }"
  BAR:
    ...
  BAZ:
    ...
profiles:
  quux:
    require: ~ => quux_aux
  quux_aux:
```

### Compilation

Options' values are converted to strings during the compilation:

- Strings, boolean, number, integer, null: Are converted as with JavaScript's
  `String()` function.
- Arrays, objects: Are converted to line-break-less JSON using an algorithm
  that is deterministic (ordering keys using the JavaScript `<` operator).
- Unset variables: For .env file targets, an unset (optional) variable will
  compiled as the variable not being present at all in the file. The postgres
  constant function will still be generated, however, returning null.
