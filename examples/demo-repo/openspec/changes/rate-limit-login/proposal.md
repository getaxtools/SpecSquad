# Rate limit the login form

## Why

The sign-in form accepts unlimited attempts, so a stolen email list can be run
against it until something works. Support has seen the pattern twice.

## What changes

Five failed attempts, then a fifteen minute pause, with a message that says so.
