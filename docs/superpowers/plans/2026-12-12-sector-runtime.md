# Sector authoring and portable world Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Compile and inspect a full Queens block, export queryable and destructible scenery.

**Architecture:** Data-only sectors drive construction. Publish stable logical pieces to the already separate player. Use F2 static layout and test fixtures.

**Tech Stack:** Node 24 TypeScript, Ink Studio retained solids and procedural geometry, browser.

**Spec:** ../specs/2026-12-12-environmentbuilder-v2-design.md

## Global Constraints

- No streaming in this repository.
- Keep only procedural splats visible in 3D. Generate cleared text from local primitives.

## Review Focus

- Sector queries must distinguish upstairs and ground floor.
- A support failure must survive a reload, without removing an unrelated shop.
- Use the same F2 metric frame, palette and data in the viewer and isolated player.

---

### E1 · Sectors

**Files:** src/sectors.ts, src/block.ts, tests/sectors.test.ts

**Interfaces:** compileBlock validates editable sector data and emits region and portal tables.

- [ ] Write the failing case. Assert invalid boundaries fail and a connected route reaches all three interiors.
- [ ] Run `node --test tests/sectors.test.ts` and verify failure on the missing behavior.
- [ ] Implement the specified interface.
- [ ] Repeat `node --test tests/sectors.test.ts`, require all assertions to pass and inspect the output.
- [ ] Commit only these files after reviewing the diff.

### E2 · Street

**Files:** src/scenery/*, src/ink.ts, tests/scenery.test.ts

**Interfaces:** generate(block) yields independent static clouds for each assembly.

- [ ] Write the failing case. Assert repeatable procedural material, street, transit and interior groups, stable IDs and no model imports.
- [ ] Run `node --test tests/scenery.test.ts` and verify failure on the missing behavior.
- [ ] Implement the specified interface.
- [ ] Repeat `node --test tests/scenery.test.ts`, require all assertions to pass and inspect the output.
- [ ] Commit only these files after reviewing the diff.

### E3 · Persistent world

**Files:** game-side player src/world/*, tests/world.test.ts

**Interfaces:** World accepts portable sector and support rules, exposes query, advance, apply and restore.

- [ ] Write the failing case. Assert route change, support failure and settlement replay including checkpoint mid-collapse.
- [ ] Run `node --test player/tests/world.test.ts` and verify failure on the missing behavior.
- [ ] Implement the specified interface.
- [ ] Repeat `node --test player/tests/world.test.ts`, require all assertions to pass and inspect the output.
- [ ] Commit only these files after reviewing the diff.

### E4 · Preload and inspect

**Files:** tools/build.ts, viewer/*, tests/export.test.ts

**Interfaces:** Export static F2 planes, assembly transforms and versioned behavior data.

- [ ] Write the failing case. Assert correct hashes, preloaded queries, assembly placement, route and changes in a clean viewer.
- [ ] Run `node --test tests/export.test.ts` and verify failure on the missing behavior.
- [ ] Implement the specified interface.
- [ ] Repeat `node --test tests/export.test.ts`, require all assertions to pass and inspect the output.
- [ ] Commit only these files after reviewing the diff.
