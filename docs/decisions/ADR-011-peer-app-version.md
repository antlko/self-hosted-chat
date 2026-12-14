# ADR-011: contacts see each other's app version

Status: accepted. Request: the info screen of a contact must say which app version their client runs (mandatory, owner decision).

## Decision
* Wire: two optional fields in the sealed `profile` body, `app` (release tag, `dev` when untagged) and `b` (first 8 hex of the build id). 1..32 characters of `[A-Za-z0-9._+-]` each, validated on decode; hostile values are dropped and the profile still applies. Old clients ignore the unknown fields (their decoder copies known fields only), so nothing breaks both ways. See PROTOCOL.md 5c.
* Sending: every profile item carries them. A new build bumps the profile `rev` once (profile setting `appKey`), so each chat gets one light item per build through the existing `profSent` dedupe, with no name or photo change and no photo resend.
* Answering: when a contact's version is news to us (first time or changed), we answer once with our profile (`force`, photo included since 2026-12-14: `profSent` only records "queued", so a peer that upgraded later would otherwise never get our current photo) to every direct chat with them. Our first announcement may have reached them while they still ran a build that ignores the fields, and `profSent` would never resend it. It cannot loop: the other side answers only when OUR version was news to it.
* Storage: plain fields `app`, `appBuild`, `appAt` on the contact record (low sensitivity, like `trust`); they leave with the store on erase. A profile without `app` never erases what is known; a contact that never sent one reads "unknown (older app)".
* UI: quiet line at the bottom of the direct chat info screen, per member row in groups. Text only.
* Privacy: tag + short build only, no platform / UA, sealed, contacts only (SECURITY.md).

## Not done
* No Settings toggle (owner called the feature mandatory). A toggle can be added later: stop adding the fields in `profsync.ts::appInfo` and the receivers fall back to "unknown".
* No hint when the contact's build differs from yours.
* The contact-move package (`engine/move/package.ts`) does not carry the fields: they are re-learned from the next profile.
