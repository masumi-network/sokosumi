# 01: Route inbound mail by Resend inbox id

**Status:** done (#9918).

The webhook verifies the signature, then routes by inbox id ([spec](../spec.md#webhook-routing)). Cuso's service did not change.

**Still open:** the owner compares production `CUSO_EMAIL_INBOX_ID` with the id of `cuso@cmo.xyz`.
