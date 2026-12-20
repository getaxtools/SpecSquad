# auth

## Purpose

How people prove who they are, and how a session ends.

### Requirement: Users sign in with an email and a password
The system SHALL accept an email address and a password, and SHALL reject a
password shorter than 12 characters.

### Requirement: Passwords are stored hashed
The system SHALL store only a salted hash, and SHALL never log a password.

### Requirement: Sessions expire
A session SHALL end after 30 days, or immediately when the user signs out.

### Requirement: A failed sign-in is rate limited
After five failed attempts the system SHALL refuse further attempts for
15 minutes, and SHALL say so rather than failing silently.
