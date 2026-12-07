#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';

const { values } = parseArgs({ options: { cwd: { type: 'string' }, by: { type: 'string' } } });
const root = path.resolve(values.cwd ?? process.env.SPECSQUAD_ROOT ?? process.cwd());

const server = createServer(root, values.by ? { by: values.by } : {});
await server.connect(new StdioServerTransport());
// stdout is the protocol channel: log only to stderr.
process.stderr.write(`specsquad-mcp serving ${root}\n`);
