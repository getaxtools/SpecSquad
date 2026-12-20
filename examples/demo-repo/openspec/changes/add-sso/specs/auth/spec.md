# auth

## ADDED Requirements

### Requirement: Users may sign in through their organisation
The system SHALL accept SAML and OIDC assertions from a provider configured for
the user's email domain.

## MODIFIED Requirements

### Requirement: Sessions expire
A session SHALL end after 30 days, immediately when the user signs out, or when
the identity provider says the session has ended.
