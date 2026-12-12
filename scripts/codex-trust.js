#!/usr/bin/env node
/**
 * @file codex-trust.js
 * @description Trust folders for Codex, so it never stops at "Trust this folder?":
 * `node scripts/codex-trust.js [DIR...]` trusts the given folders (and their repositories), or with
 * no folder every git repository and worktree under the home folder. Prints what it added. Meant for
 * cron, so repositories made outside the dashboard are trusted too. See server/lib/codex-trust.js.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

"use strict";

const path = require("node:path");
const { trust, repositories } = require("../server/lib/codex-trust");

const dirs = process.argv.slice(2).map((d) => path.resolve(d));
const added = trust(dirs.length ? dirs : repositories());
for (const d of added) console.log(`trusted ${d}`);
