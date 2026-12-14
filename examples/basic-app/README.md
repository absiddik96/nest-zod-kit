# basic-app

A minimal NestJS app (ESM, `moduleResolution: nodenext`) that uses nest-zod-kit: one `POST /users` route with a request DTO, a `@Returns` response allowlist and the default error body. `scripts/smoke.mjs` also runs it against the packed tarball (the `basic-app` smoke case).

## Run it

It installs the package from this repository (`"nest-zod-kit": "file:../.."`), so build the package first:

```sh
# in the repository root
pnpm install
pnpm run build

# in examples/basic-app (npm, not pnpm: the app is not part of the repository's pnpm install)
cd examples/basic-app
npm install
npm run build
npm start          # Listening on http://127.0.0.1:3000
```

`.npmrc` sets `install-links=true`, so npm copies the package (what `npm pack` would publish: the package's `files`, that is `dist/`, README, LICENSE and, once there is a release, CHANGELOG) instead of symlinking the repository; a symlink would load a second copy of `@nestjs/*` and zod from the repository's `node_modules`. After you rebuild the package, run `npm install` again to pick up the new `dist/`. `PORT=4000 npm start` picks another port.

## Try it

A valid request: the name is trimmed, the email lowercased, and `passwordHash` (which the controller returns but `UserResponse` does not declare) is stripped from the response:

```sh
curl -s -i http://127.0.0.1:3000/users \
  -H 'content-type: application/json' \
  -d '{"name":"  Ada Lovelace ","email":"ADA@Example.COM"}'
```

```text
HTTP/1.1 201 Created
…
{"id":1,"name":"Ada Lovelace","email":"ada@example.com"}
```

An invalid request: a missing name, a malformed email and a field the DTO does not declare:

```sh
curl -s -i http://127.0.0.1:3000/users \
  -H 'content-type: application/json' \
  -d '{"email":"not-an-email","role":"admin"}'
```

```text
HTTP/1.1 422 Unprocessable Entity
…
{"error":{"code":"VALIDATION_FAILED","details":[{"field":"name","code":"REQUIRED"},{"field":"email","code":"INVALID_EMAIL","params":{"format":"email"}},{"field":"role","code":"UNKNOWN_FIELD"}]}}
```

The same two responses are what the smoke test compares byte for byte; when you change them, update `scripts/smoke.mjs`.
