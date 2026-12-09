# Sharing with people and MCP integrations

Every list editor can invite or remove another editor. There is no list owner role.

The sharing dialog accepts a person's email or an integration's anonymous Firebase
Auth UID. Email invitations appear in Todo when that person signs in with the
same verified email. Entering an email does not look up or disclose an account.
MCP integrations authenticate anonymously with Todo's ordinary Firebase client
SDK and accept invitations addressed to their UID.

Suggestions are computed by replaying incoming and outgoing sharing actions,
including old actions, declined invitations and revoked shares. Old UID-only
actions remain usable suggestions; Todo can fetch a minimal name/photo profile
for a known UID. An old contact whose profile is unavailable appears as its UID.
There is no contact migration or backfill. The browser cache version changes so
old globally downloaded user directories are replaced by replayed contacts.

## Access boundaries

- `users/{email}` remains the private notification record. Only the verified
  account with that email may read/write it, with its own UID. Collection queries
  are denied. Existing notification Functions keep their current contract.
- `profiles/{uid}` contains only a name and photo. Registered users can get an
  exact UID, but cannot enumerate profiles. Anonymous users can only get their
  own profile. A profile's display name is not proof of identity.
- List actions and activity require an existing editor grant. Actions are
  append-only, bound to their authenticated creator and the list in their path.
  Global actions are also append-only and limited to supported operations.
- An invitation grants no list access until accepted. Acceptance atomically
  records acknowledgements, creates the editor grant, and appends the recipient's
  normal share action. Rules require the original addressed invitation and its
  inviter's current editor access. A declined or cancelled invitation cannot be
  accepted. An already consumed invitation cannot recreate a removed grant.
- Removal deletes the editor grant immediately. The existing notification flow
  and recipient removal action update the UI; access does not depend on the
  recipient being online. MCP clients can act normally until an operation reports
  lost access; no polling or preflight access checks are required.

New lists/labels use `todo-<UUID>` IDs and an atomic creation record plus first
editor grant. The initial `name` action retains its existing zero timestamp;
subsequent actions require server timestamps. The record is provenance, not
ownership. Existing list IDs and editor paths are unchanged. An absent parent document on a legacy list can never
be used to grant oneself access.

## Client protocol

Invitations retain `accept_pending_share` with the list ID payload and add
`listName`, authenticated sender metadata, and optionally `targetEmail`.
Email recipients use `email:<URI-encoded lower-case email>` as the addressed path.
Clients watch their UID requests and, for verified accounts, their `targetEmail`
requests. Neither query grants a global inbox or user-directory view.

`src/lib/sharing.ts` implements the acceptance batch. Given invitation ID `I`,
sender `S`, addressed target `T`, recipient `R` and list `L`:

1. Create `from/R/to/R/requests/I-accepted` and the matching acknowledgement to S,
   with `accept_request` payload `{id: I, sharerUid: S, invitationTarget: T, listId: L}`.
2. Record the same decision at `from/S/to/T/decisions/I`. This immutable event
   gives cancellation and consumption a single address, including email shares
   whose recipient UID was initially unknown. Cancellation fails if acceptance
   already committed, and acceptance fails if cancellation already committed.
3. Create `editors/L/R/editor` with `{email, invitationId: I, inviterUid: S, invitationTarget: T}`.
4. Create `from/R/to/R/requests/I-apply` with `accept_pending_share`, payload L,
   and `invitationId`, `sharerUid`, `invitationTarget`.

Declining uses `I-rejected` acknowledgements without a grant or apply action.
Cancelling a pending invitation appends `I-cancelled` at its original addressed
path with `cancel_share_invitation`, payload `{id: I, listId: L}`. Ordinary removal
retains `revoke_share` and deletes the target's editor grant in the same batch.

## Review and deployment

`npm run test:rules` runs access tests against a local Firestore emulator (Java
21 required). CI runs them independently of the web and reducer tests.

The deployment script applies restrictive Firestore rules before enabling
anonymous Auth. `firebase.json` enables only the additional anonymous provider;
Google sign-in and existing notification Functions are unchanged. Deploy the
indexes and wait for the `targetEmail, timestamp` collection-group index to be
ready before using email invitations. Older clients must reload to use the new
creation and acceptance batches; their unconditional editor enrollment is denied.

PR work changes source configuration only. Production Auth and rules are not
changed by a Hosting preview.
