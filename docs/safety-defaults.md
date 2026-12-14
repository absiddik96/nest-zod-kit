# Safety defaults

What the package does without being asked, and why.

| Default                                  | Protects against            |
| ---------------------------------------- | --------------------------- |
| Unknown keys are rejected at every level | mass assignment             |
| `max` is required on strings and arrays  | cheap denial of service     |
| A `max` is checked before any pattern    | slow regular expressions    |
| Deep and key-flooded input is rejected   | stack overflow, huge errors |
| String input is trimmed and normalized   | lookalike duplicates        |
| Emails are lowercased                    | duplicate accounts          |
| Blank strings are never a value          | `"   "` passing as a name   |
| No type coercion in bodies               | `"12"` passing as a number  |
| Untyped arguments are refused at startup | forgotten DTOs              |
| `@Returns` strips undeclared keys        | leaking internal fields     |
| No input values in errors and logs       | leaking passwords and data  |

- **Unknown keys** fail with `UNKNOWN_FIELD`, in DTOs and in raw zod objects alike, so a client cannot slip `role: 'admin'` past a DTO that does not declare it.
- **Lengths:** `max` is required on `@Str`, `@Matches`, `@ArrayOf` and `@QueryArray`. `@Email` (254), `@Url` and `@Format` (2048) have default limits. Where there is a `max`, it is checked before the pattern; `@Uuid`, `@ObjectId`, `@DateOnly` and `@DateTime` have none, and their fixed patterns reject even a 1 MB value in milliseconds. A `max` bounds the input, not the pattern's cost: an exponential pattern (`/^(a+)+$/`) is slow even on 30 characters, so keep your own `@Matches` patterns linear. `@QueryArray` stops splitting one item past `max`.
- **Deep input:** more than 32 levels of nested objects (or more than `2 × 32` levels of objects and arrays below the DTO) fail with one `TOO_DEEP`, checked before anything else is parsed. Change the limit with the module option `maxDepth` (for what the pipe parses; `parseDto` / `safeParseDto` use 32 unless given `{ maxDepth }`) or per DTO with `@Dto(name, { maxDepth })`. `parseDto`, `safeParseDto` and the pipe never throw for deep input (a stack overflow while parsing class instances, `Map`s, `Set`s or values behind getters is one `TOO_DEEP` too); a schema parsed directly (`schemaOf(Dto).safeParse`) is not limited. See [the depth limit](nested-objects.md#depth-limit).
- **Key floods:** after 20 unknown keys one `TOO_MANY_UNKNOWN_FIELDS` detail stands for the rest, and after 100 details one `TOO_MANY_ISSUES`. See [Caps](errors-and-messages.md#caps).
- **Normalization:** `@Str` and `@Matches` trim and NFC-normalize, so the same Bangla (or any) text always has one encoding and uniqueness checks and lookups work. `@Email`, `@Url`, `@Format` and `@Uuid` trim only (and `@Email` lowercases, so `A@B.com` and `a@b.com` are one account). `@Enum` and `@Literal` match exactly: `' a'` is not `'a'`.
- **Blank strings** (`""`, whitespace, and the zero-width characters U+200B to U+200D, U+2060 and U+FEFF) are `null`: a required field cannot be satisfied with `"   "` or a zero-width space. Other invisible characters (U+00AD, U+034F, U+180E, U+200E/U+200F, U+2800, the Hangul fillers such as U+3164) are not blank: where a value must be visible text, require it with `@Matches`.
- **Coercion:** JSON already has numbers and booleans. Only the `Query*` decorators convert strings.
- **Untyped arguments:** an HTTP `@Body()`, `@Query()` or `@Param()` without a DTO or schema is a startup error, not a hole. See [What the pipe validates](nest-integration.md#what-the-pipe-validates).
- **Responses:** `@Returns` strips `passwordHash` and `__v`, and refuses open-ended response fields at startup. A response that does not match its DTO is logged (paths and codes, no values) and answered with a 500. See [Responses](responses.md).
- **Echoes:** errors and logs carry paths and codes only. Client-sent keys in paths are escaped (`\uXXXX` for control characters, all bidi controls including LRM/RLM/ALM, and unpaired surrogates; keys with `.`, `[`, `]`, `"`, `\`, `…` or no characters are written in brackets as `["…"]`, so a path cannot be forged) and cut to 100 characters (a cut never splits an emoji sequence, a letter with its accents, or an escape), and a whole `field` to 300 (it then ends with `.…`), so they cannot forge log lines or bloat the error body.
