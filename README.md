# spec-links

Resolves a spec reference to the exact file and line it names,
finds what references a spec item, and checks that a codebase
references every requirement it serves.

A package keeps its spec in a `spec/` folder. A reference such as
`entities.booking.rules.no-overlap` names one thing in it. This
package turns the reference into a file and a line, and the other way
round lists every place that references a given thing. It knows how
references are written and read; it knows nothing about what an
entity, a requirement or a schema means.

## How references work

A reference is a path of parts joined by dots. It walks the `spec/`
folder: folders, then a file without its extension, then keys inside
the file.

```
entities.booking.rules.no-overlap
   |        |      |       |
 folder   file    key     key      spec/entities/booking.yaml
```

**A name and a colon** point outside the package.
`room-booking:requirements.book.confirm` is
`requirements.book.confirm` from the `spec/` folder of the package or
solution called `room-booking`. The name is the one the target gives
itself. After the colon the path is always complete.

**Without a colon** the reference resolves inside its own package,
nearest first. It starts at the key it is written under, checks that
key's siblings, then each enclosing mapping up to the top of the
file, then the files and folders beside the file, and so on up to
`spec/`. The nearest match wins on the first part only; the rest of
the path resolves from there or the reference is an error.

```yaml
# spec/entities/booking.yaml
properties:
  room:
    type: entities.room        # spec/entities/room.yaml
lifecycles:
  status:
    starts: states.held        # the sibling key below
    states:
      held: made, not yet confirmed
rules:
  no-overlap:
    rule: No two bookings of a {properties.room} overlap.
```

Only the key a reference is written under is skipped. Keys above it
are candidates like any other, so `type: room` under the property
`room` would find that property, and the entity is written
`entities.room`.

Code outside `spec/` has no keys around it, so a reference there is
a complete path: `@spec(entities.booking.rules.no-overlap)`.

### What a path can name

| File | Parts after the file name |
| --- | --- |
| YAML | mapping keys, as deep as they go |
| GraphQL | a type, then a field or enum value, then an argument; `extend type` is merged |
| Gherkin | nothing; the file resolves to its `Feature:` line |
| anything else | nothing; the file resolves to line 1 |

Two limits follow from the path: a folder and a file in the same
folder can't share a name, and a key can't contain a dot.

A file named `<name>.draft.<extension>` is read in place of
`<name>.<extension>`, and is referenced by the same path.

### Finding another package

A name before a colon is looked up in two steps.

1. `spec-locations.yaml`, the nearest one at or above the referencing
   package. It maps each name to where that package is, in one of two
   forms:

   ```yaml
   # A folder, relative to this file.
   room-booking: ../room-booking

   # A git reference: the repository, a tag or commit, and optionally
   # the folder inside the repository the package is in.
   contact-formats:
     git: https://github.com/acme/shared-specs
     ref: v1.2.0
     path: packages/contact-formats
   ```

   A folder only works where everyone keeps their checkouts in the
   same place. A git reference works on any computer, so it is the
   form to commit. `ref` is required; `path` can't leave the
   repository.

2. Installed Node packages, as `require` would find them from the
   referencing package.

The map only says where something is. The key has to be the name the
target declares, which is `name` in its `package.json` or `solution`
in its `spec/solution-spec.yaml`; a mismatch is an error, and so is a
name found by neither step. A package can reference itself by its own
name.

### Where the checkouts are

A git reference names a repository, not a folder, so each computer
says where it keeps its checkouts. The checkout of a repository is
found in this order:

1. `spec-locations.local.yaml`, beside `spec-locations.yaml`. It is
   for one computer only, so add it to `.gitignore`:

   ```yaml
   checkouts:
     github.com/acme/shared-specs: ../shared-specs
     https://github.com/acme/room-booking.git: ~/work/room-booking
   ```

   A repository can be written as any of its URLs:
   `git@github.com:acme/app.git`, `https://github.com/acme/app` and
   `github.com/acme/app` are the same. Paths are relative to the file,
   and `~` is the home folder.

2. A folder named after the repository, such as `shared-specs`, in a
   checkouts root. A checkouts root can be set, all at once, as:
   - the `checkoutsRoot` option of `createResolver`, or
     `--checkouts-root` on the command line;
   - `checkouts-root` in `spec-locations.local.yaml`, a folder or a
     list of them;
   - the `SPEC_LINKS_CHECKOUTS_ROOT` environment variable, folders
     separated as in `PATH`.

   They are looked in in that order, and the first folder that exists
   is used.

3. Otherwise the reference fails with `checkout-missing`, naming the
   repository and ref to clone.

spec-links only reads checkouts. It doesn't clone a repository or
check which commit a checkout is at; setting up checkouts is left to
the caller. `listMissingCheckouts(fromDir, { checkoutsRoot })` lists
the git references in the nearest map that have no checkout, as
`{ file, missing }`, each `{ name, git, ref, path, line, tried }`,
where `tried` is every folder looked in. It returns null when there
is no map.

## Install

It isn't on npm yet. Install it from this repository, at a tag:

```
npm install github:clarabstract/spec-links#v0.1
```

It needs Node 20 or later.

## Use

```js
import { createResolver, findReferencesTo, listFilesToScan } from 'spec-links';

const resolver = createResolver();
const target = resolver.resolve('states.held', {
  file: '/work/room-booking-service/spec/entities/booking.yaml',
  line: 36,
  column: 13,
});
// { ok: true, file: '.../spec/entities/booking.yaml', line: 38, column: 7,
//   kind: 'key', root: '.../room-booking-service', name: null, draft: false,
//   path: ['entities', 'booking', 'lifecycles', 'status', 'states', 'held'] }

const files = listFilesToScan('/work/room-booking-service');
findReferencesTo(resolver, target, files);
// [{ file, line, column, start, end, text, kind }, ...]
```

`resolve(reference, from)` takes the place the reference is written:
`{ file }` with `offset`, or `line` and `column`, or neither for the
top of the file. A reference that doesn't resolve returns
`{ ok: false, code, message, at }`, where `code` is one of
`malformed`, `no-spec-folder`, `not-found`, `no-such-key`,
`ambiguous`, `unreadable`, `unknown-name`, `name-mismatch`,
`location-missing`, `location-invalid`, `checkout-missing`. The message names things by their spec path.
`at` is `{ file, line }` for the place the resolving stopped, such as
the mapping that lacks the key, or null when there is no such place.

`path` is the complete path of the target from its `spec/` folder.
Two references name the same thing when their `root` and `path` are
equal, however each was written.

`createResolver(options)` takes:

| Option | Use |
| --- | --- |
| `readText(file)` | supply text that isn't on disk, such as an unsaved editor buffer |
| `fileReaders` | how each file extension is read into keys |
| `packageLocators` | how a name is found when the location map doesn't list it; Node by default |
| `nameDeclarations` | where a package or solution declares its name |
| `checkoutsRoot` | a folder, or a list, holding checkouts of the repositories git references name |

### Where references are written

`listReferenceSites(file, text)` returns each place in a file where a
reference is or may be written, as `{ text, start, end, kind }`.

| Kind | Where | Meant as a reference |
| --- | --- | --- |
| `marker` | inside `@spec(...)`, in any file | always |
| `brace` | `{...}` inside YAML text | always |
| `value` | a whole YAML value, or a string argument of a GraphQL directive | only when it resolves |

The package can't tell which YAML fields hold references, so a
`value` is anything shaped like one. `findReferencesTo` counts a
`value` only when it resolves, and leaves out a file naming itself,
as `entity: booking` does in `entities/booking.yaml`.

### What a comment annotates

`findAnnotatedComments(text, options)` returns each comment holding a
`@spec(...)` marker, with its references and its `subject`, the line
it annotates: the code before a comment that ends a line, or else the
first line after it that is neither blank nor a comment. Consecutive
whole-line `//` or `#` comments count as one. It knows what comments
look like, not any language, so a tool that knows the language maps
the subject line to a declaration. `options.styles` picks from
`block` (`/* */`), `line-slash` (`//`), `line-hash` (`#`), `line-dash`
(`--`) and `html` (`<!-- -->`); the default leaves out `line-hash`,
which starts a heading in Markdown, and `line-dash`, which is an
operator in many languages. `commentStylesFor(file)` gives the styles
for a file by its extension: `block` and `line-dash` for `.sql`, the
default for any other. Each reference also carries `argument`, the name
it's listed under in the marker, such as `partly` in
`@spec(partly: "...")`, or null for a bare path.

The command `annotations` prints the same for files, and for every
file in a folder, as
`file:line  subject` with the references indented under it, or as
JSON with `--json`. It picks the styles by extension unless `--style`
says otherwise, so a table, column or constraint in a migration is
annotated like code:

```sql
-- @spec(entities.booking)
CREATE TABLE booking (
  -- @spec(entities.booking.rules.valid-slot)
  CONSTRAINT booking_valid_slot CHECK (end_at > start_at)
);
```

### What is defined at a position

`findDefinitionAt(resolver, file, text, offset)` is the other
direction: the spec item whose name is written at a position, for an
editor's "find references" on a definition. The name can be a YAML
key, a GraphQL type, field, enum value or argument, or the line a
file with no keys resolves to, such as a `Feature:` line.

It returns what `resolve` returns for a reference to that item, so
the result goes straight to `findReferencesTo`, plus `start` and
`end`, the offsets of the name. `path` is null for a key in a mapping
inside a list. The result is null when the position isn't on a name,
the file isn't inside a `spec/` folder, or `text` isn't the text the
resolver reads for that file.

## Command line

```
spec-links resolve <reference> [--from <file>[:line[:column]]]
spec-links references <reference> [--from <file>[:line[:column]]] [--in <folder>]...
spec-links coverage [--in <folder>]... [--requirements <reference>]...
                    [--slices <folder>]... [--component <name>]
                    [--from <file>[:line[:column]]] [--markers-only] [--json]
spec-links missing-checkouts [--from <folder>] [--json]
spec-links annotations <file or folder>... [--style <name>]... [--json]
```

`resolve` prints `file:line`. `references` prints each reference as
`file:line:column  text`, looking in every `--in` folder, or the
current folder. Without `--from` the reference is resolved as if
written in a file in the current folder. The exit code is 1 when the
reference doesn't resolve and 2 when the command line is wrong.

### Coverage

`coverage` checks a codebase against its requirements: every
requirement is referenced at least once in the `--in` folders, and
every `@spec(...)` marker there resolves. It prints a line for each
requirement nothing references and each marker that doesn't resolve,
then a count, and exits 1 when there is either:

```
uncovered  room-booking:requirements.view.free-rooms  .../spec/plan/room-booking/spec/requirements.yaml:37
dangling   .../src/rooms.js:12:10  room-booking:requirements.view.free  (requirements.view has no key "free")
11 requirements, 10 covered; 36 markers, 1 dangling
```

The requirements come from one of two places.

- **Slices**, by default. A package that serves a solution keeps a
  copy of its part of the plan in `spec/plan/<solution>/`, with the
  statements in `spec/requirements.yaml`, keyed by group and then
  name. Every slice in `spec/plan/` of each `--in` folder is read, or
  in each `--slices` folder instead. A slice holds only the
  requirements on its component, so all of them are checked.
- **`--requirements <reference>`**, any number of times: a reference
  to a folder, a file or a key, such as `room-booking:requirements`
  for a solution laid out by the solution planner, one
  `.feature` file per requirement. Each file under a folder is a
  requirement, if a reader is registered for its extension, so notes
  such as `AGENTS.md` aren't. In a file, each key with nothing under it
  is one.

`--component <name>` narrows that to what the component lists under
`components.<name>.requirements` in each source's
`spec/solution-spec.yaml`. An entry there that doesn't resolve is
reported as a problem.

A reference covers a requirement when it names the requirement or
something inside it. A marker always counts, and so does a YAML value
or brace, or a GraphQL directive argument, that resolves, such as
`serves: [room-booking:requirements.view.day-plan]` in an entity spec.
`--markers-only` counts markers alone. Files in a requirement source's
own `spec/` folder never count, since the solution spec there lists
every requirement by reference. Only markers are reported as dangling:
any other value is a reference only when it resolves.

`--json` prints `{ requirements, uncovered, dangling, problems,
markers }`, each requirement with the `references` that cover it.

The same check is available as functions: `listRequirementsUnder`,
`findSlices`, `readComponentRequirements` and `checkCoverage`.

### Missing checkouts

`missing-checkouts` prints each git reference without a checkout as
`name`, `git`, `ref` and `path`, separated by tabs, or the whole list
as JSON with `--json`. It exits 0 either way. Every command takes
`--checkouts-root <folder>`, any number of times.

## Limits

- The package of a file is found from the nearest folder named `spec`
  above it, or else the nearest folder that contains one. A project
  that keeps unrelated files in a folder called `spec`, as some test
  suites do, is read as if that folder were its spec.
- A key in a mapping inside a YAML list resolves from nearby, but has
  no complete path, so nothing outside the list can reference it.
- Only Node packages are located without a map entry. Another
  language needs its own locator passed in `packageLocators`.

## Tests

```
npm test
```
