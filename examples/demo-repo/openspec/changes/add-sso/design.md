# Design

The provider is resolved from the email domain, so a user types their address
once and lands at the right identity provider.

A password account and an SSO account for the same address are the same account:
linking happens on first SSO sign-in, after the password is verified once.
