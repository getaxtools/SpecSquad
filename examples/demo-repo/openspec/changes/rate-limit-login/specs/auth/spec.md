# auth

## ADDED Requirements

### Requirement: A failed sign-in is rate limited
After five failed attempts the system SHALL refuse further attempts for
15 minutes, and SHALL say so rather than failing silently.
