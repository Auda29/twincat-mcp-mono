![Pi TwinCAT ADS Extension](./logo.png)

# twincat-mcp

Official TwinCAT MCP monorepo for ADS-backed packages:

- `twincat-mcp-core`: transport-agnostic ADS runtime and safety model
- `pi-twincat-ads`: Pi extension package backed by the core runtime
- `twincat-mcp`: MCP stdio server backed by the core runtime

The packages share one TypeScript workspace and one ADS domain layer. Protocol
adapters stay thin: Pi owns lifecycle hooks and context injection, MCP owns MCP
tool registration and stdio transport, and the core owns ADS operations.

## Engineering 0.8.0

The Editor profile adds `plc_source_apply_batch` (`source.applyBatch`) to stage
up to 20 Structured Text edits and new PLC object creations behind one native
consolidated approval dialog, with chained same-file edits, stop-on-first-failure
execution, and per-edit undo journals.

Use the [Engineering 0.8.0 release](https://github.com/Auda29/twincat-mcp-mono/releases/tag/engineering-v0.8.0)
and verify the schema 2 receipt and downloaded assets. The Analysis, Build,
Editor, and Debug catalogs contain 6, 11, 17, and 20 tools respectively.

## Historical Engineering 0.7.0

The read-only `plc_find_references` and `plc_get_call_hierarchy` tools analyze
saved TwinCAT Structured Text. Results identify binding confidence and report
partial coverage when the analyzer encounters constructs outside its supported
subset.

Use the [Engineering 0.7.0 release](https://github.com/Auda29/twincat-mcp-mono/releases/tag/engineering-v0.7.0)
and verify the schema 2 receipt and downloaded assets. The Analysis, Build,
Editor, and Debug catalogs contain 6, 11, 16, and 20 tools respectively.

## Historical Engineering 0.6.0

The read-only Analysis profile exposes source discovery, source reads, and IDE
Error List and Output snapshots. The Build profile consolidates project builds
under `plc_build_project`. Debug adds scoped, read-only ADS symbol discovery and
target metadata. Offline analysis can read saved PLC tasks and TwinCAT I/O
mappings, including hardware stored in split `.xti` files.

Use the [Engineering 0.6.0 release](https://github.com/Auda29/twincat-mcp-mono/releases/tag/engineering-v0.6.0)
and verify the schema 2 receipt and downloaded assets. The Analysis, Build,
Editor, and Debug catalogs contain 6, 11, 16, and 20 tools respectively.

## Historical Engineering 0.5.13 TwinCAT build preflight compatibility

Engineering 0.5.13 accepts PLC projects with zero imports or one allowlisted
import and detects duplicate import element names case-insensitively. On
TwinCAT 3.1.4024.78, if a nested PLC dependency owner's
`BuildDependency.Project.UniqueName` returns COM `E_FAIL`, build preflight
verifies the owner against the attested PLC project using `FullName` and the
solution-relative project path.

Use the [Engineering 0.5.13 release](https://github.com/Auda29/twincat-mcp-mono/releases/tag/engineering-v0.5.13)
and verify the schema 2 receipt and downloaded assets. The Build, Editor, and
Debug catalogs contain 9, 16, and 15 tools respectively.

## Historical Engineering 0.5.9 Automation Interface ST Editor

Engineering 0.5.9 adds project-wide Structured Text discovery, approved
declaration and implementation edits, and approved PLC object creation to the
authenticated Editor profile. The host supplies the scoped source callbacks and
three additional authoritative type names through the existing nine-parameter
factory. Standalone creation requires a verified physical parent. The host
checks dirty editor state before rollback and reports when newly created files
still require a project save.

Use the [Engineering 0.5.9 release](https://github.com/Auda29/twincat-mcp-mono/releases/tag/engineering-v0.5.9)
and pin its schema 2 receipt and downloaded assets. Build has 9 tools, Debug
has 11, and Editor has 16 with the new source creation tool. Build and Debug
catalog bytes match 0.5.8.

An isolated TwinCAT 3.1.4024.78 x86 probe verified the source operations.
See [Release Flow](docs/release-flow.md) for the verification limits and the
release notes for the assembled runtime audit. This GitHub artifact release
does not publish packages to npm.

## Historical Engineering 0.5.8 host-scoped Debug reads

Engineering 0.5.8 adds nullable `configuredAdsPort` to the bound online project
observation and lets the trusted native host select `symbolScope: "all"` for
read-only Debug access, alongside existing explicit symbol allowlists.
The host owns automatic connection settings and policy; MCP tools cannot issue
grants. Reads remain scalar-only, at most eight symbols per call, with fresh
target/grant/scope checks throughout. Configured addresses are not proof of an
existing login's endpoint. Missing or invalid port evidence stays unknown.

The release retains 0.5.7's replacement of association/build `Type.InvokeMember` calls with
the selected interface's property and method metadata. It rejects ambiguous or
incompatible signatures before invoking and never retries a failed call.
This addresses the reported native crash in `ITcSmTreeItem.ChildCount` dispatch;
managed fixtures do not establish live host acceptance.

The release retains 0.5.6's unnamespaced `PlcProjectDef/ProjectPath` XML
structure reported for TwinCAT 3.1.4024.78 PLC children, alongside `PlcDef`.
Mixed or duplicate definitions and unverifiable paths still fail closed.

The [Engineering 0.5.8 release](https://github.com/Auda29/twincat-mcp-mono/releases/tag/engineering-v0.5.8)
has its own schema 2 integrity receipt. It preserves 0.5.5's factory9 and
separate Build (9 tools), Editor (15 tools) and Debug (11 tools) catalogs.
The Debug catalog descriptions change; pin its new receipt-bound hash.
The default Build child has no source tools; Editor source access requires
the separately selected host profile and scoped callbacks. Ordinary ST editor
writes remain unsupported. No dependency upgrades or npm publication are included.
See [Release Flow](docs/release-flow.md) for verification and remaining limits.

## Historical Engineering 0.5.4 diagnostics update

[Engineering 0.5.4](https://github.com/Auda29/twincat-mcp-mono/releases/tag/engineering-v0.5.4)
changes association interop failure diagnostics only: fixed per-interface codes
distinguish missing, ambiguous and failed loaded-type inspection. The resolver
still fails closed and does not load vendor assemblies or choose an arbitrary
candidate. The reported Beta 5 interop incident's actual cause remains
unconfirmed; this release does not claim a functional loading fix.

The nine-tool/source-disabled boundary below is unchanged. Protocol 1, native
assembly version 1.0.0.0 and receipt schema 1 remain compatible. Use the 0.5.4
release's own receipt and source commit; do not reuse the older asset hashes.
See [Release Flow](docs/release-flow.md) for the release process and limitations.

## Base integration release: Engineering 0.5.3

[Engineering 0.5.3](https://github.com/Auda29/twincat-mcp-mono/releases/tag/engineering-v0.5.3)
is a GitHub artifact release pinned to
`99de69b8cedec780a68a89a631132ea6eb76cf0b`. It did not publish version 0.5.3
to npm. Use the released runtime/source archives and integrity receipt described
in [Release Flow](docs/release-flow.md), rather than assuming an unversioned npm
install selects these bytes. Node.js 20 or newer is supplied separately.

There are two engineering paths:

- The ordinary configured-file backend reads saved project/POU files. It has no
  live IDE session, cannot establish editor dirty state and cannot compile.
- The Assistant-owned authenticated child receives an exact already-bound IDE
  session and exposes nine session/build/diagnostic tools. It can submit an
  explicitly approved selective PLC build with unchanged configuration/platform,
  then return build-owned diagnostics/output. Native diagnostic navigation
  requires an explicit click and revalidated source/ErrorItem evidence.

All new ST-editor discovery/read/preview/apply/rollback/journal operations are
**inactive in the release configuration**. The host selects factory7 with a null
editor accessor, rejects `source.*` and hides source UI; the child omits source
tools. All fifteen development definitions and their implementation remain in
the repository behind trusted in-code opt-in. The ordinary saved-file read tools
remain available. The dedicated child exposes no ADS runtime writes, activation,
download, login, run/stop or force actions.

Hosted Node and Windows native CI, fixtures, packaging probes and independent
review passed for this release. They do not establish real-host acceptance.
The shipped runtime retains one high Zod 3 and one low fast-xml-parser dependency
advisory, documented in [Release Flow](docs/release-flow.md). Normal-ST writes
also lack a proven exact-section atomic transaction contract.

## Packages

| Package | Path | Purpose |
| --- | --- | --- |
| `twincat-mcp-core` | `packages/core` | Config validation, `AdsService`, runtime operations, watches, write gates |
| `pi-twincat-ads` | `packages/pi` | Pi extension, tools, hooks, skill bundle, local smoke runner |
| `twincat-mcp` | `packages/mcp` | MCP stdio server exposing the same core PLC operations as tools |

## Workspace Commands

```bash
npm run check
npm run check:workspace
npm test
npm run build
npm run pack:dry-run
```

The root test command runs Core, Pi, and MCP tests separately. The workspace
check verifies internal Core dependencies stay on the matching package version.
`pack:dry-run` validates package contents for all three published packages.

## Configuration

All packages use the same core runtime config. Router mode is the default and is
the usual choice when the host already has a working ADS router:

```json
{
  "connectionMode": "router",
  "targetAmsNetId": "localhost",
  "targetAdsPort": 851,
  "readOnly": true,
  "writeAllowlist": [],
  "contextSnapshotSymbols": [],
  "notificationCycleTimeMs": 250,
  "maxNotifications": 128,
  "maxWaitUntilMs": 600000,
  "services": {
    "plc": {
      "targetAdsPort": 851,
      "symbolGroups": {}
    },
    "nc": {
      "targetAdsPort": 500,
      "axes": []
    },
    "io": {
      "targetAdsPort": 300,
      "dataPoints": [],
      "groups": {}
    }
  },
  "diagnostics": {
    "maxEvents": 50,
    "maxLogBytes": 65536,
    "eventSources": [
      {
        "id": "local-windows-application",
        "kind": "windowsEventLog",
        "logName": "Application",
        "providerNames": ["TwinCAT", "Beckhoff", "TcSysSrv", "TcSysUi", "TcIoSrv", "TcNc", "TcEvent"],
        "commandTimeoutMs": 8000
      }
    ],
    "logSources": [
      {
        "id": "local-windows-application-log",
        "kind": "windowsEventLog",
        "logName": "Application",
        "providerNames": ["TwinCAT", "Beckhoff", "TcSysSrv", "TcSysUi", "TcIoSrv", "TcNc", "TcEvent"],
        "commandTimeoutMs": 8000
      }
    ]
  }
}
```

Direct mode is available when no local ADS router is available and the client
connects directly to the PLC or router endpoint:

```json
{
  "connectionMode": "direct",
  "targetAmsNetId": "192.168.1.120.1.1",
  "targetAdsPort": 851,
  "routerAddress": "192.168.1.120",
  "routerTcpPort": 48898,
  "localAmsNetId": "192.168.1.50.1.1",
  "localAdsPort": 32000,
  "readOnly": true,
  "writeAllowlist": [],
  "services": {
    "plc": {
      "targetAdsPort": 851,
      "symbolGroups": {
        "machine": ["MAIN.State", "MAIN.Mode"]
      }
    },
    "nc": {
      "targetAdsPort": 500,
      "axes": [
        { "name": "X", "id": 1 }
      ]
    },
    "io": {
      "targetAdsPort": 300,
      "dataPoints": [
        {
          "name": "Input1",
          "indexGroup": 61472,
          "indexOffset": 128000,
          "type": "BOOL"
        }
      ],
      "groups": {
        "inputs": ["Input1"]
      }
    }
  }
}
```

Common fields:

- `targetAmsNetId`: target AMS Net ID, or `localhost` for loopback
- `targetAdsPort`: PLC runtime ADS port, usually `851`
- `readOnly`: config-level write gate, defaults to `true`
- `writeAllowlist`: exact symbol names allowed for writes
- `contextSnapshotSymbols`: symbols read for Pi lifecycle context
- `notificationCycleTimeMs`: default watch cycle time, default `250`
- `maxNotifications`: local notification cap, default `128`
- `maxWaitUntilMs`: maximum accepted `plc_wait_until` timeout, default `600000`
- `services.plc.targetAdsPort`: effective PLC ADS port, default `851`
- `services.plc.symbolGroups`: named PLC symbol groups for `plc_read_group`
- `services.nc.targetAdsPort`: NC ADS port, default `500`
- `services.nc.axes`: configured NC axes for `nc_list_axes`, `nc_read_axis`, and `nc_read_error`
- `services.io.targetAdsPort`: IO ADS port, default `300`
- `services.io.dataPoints`: named IO raw ADS addresses with `indexGroup`, `indexOffset`, and type
- `services.io.groups`: named IO data point groups for `io_read_group`
- `diagnostics.eventSources`: sources for `tc_event_list` and `tc_runtime_error_list`
- `diagnostics.logSources`: sources for `tc_log_read`; supports local Windows Event Log and configured files
- `diagnostics.maxEvents` / `diagnostics.maxLogBytes`: caps for diagnostic output

`tc_diagnose_errors` and `tc_diagnose_runtime` are deliberately small bundles
over these same sources. Prefer the individual tools when you already know the
exact PLC symbol, NC axis, IO point, event source, or log source. Use the combo
tools for first-pass triage when the user asks for "what is wrong right now?"
or a compact TwinCAT-wide runtime health check.

## ADS runtime safety model

Writes are blocked unless all three gates allow them:

1. Config gate: `readOnly` must be `false`.
2. Runtime gate: write mode must be switched to `enabled`.
3. Symbol gate: the exact symbol name must be listed in `writeAllowlist`.

The safe default is read-only everywhere. Read tools, state tools, and watches
remain available while writes stay blocked.
These gates control ADS writes; they do not authorize engineering builds or
source changes. The bound child has its own explicit native approval lane and
keeps all source-editor operations disabled in the release configuration.

## Pi Usage

Install the Pi package after it has been published or packed:

```bash
pi install npm:pi-twincat-ads
```

This registry command is not an installation pin for the GitHub-only 0.5.3
release. Its package tarballs are separate assets; the assembled Engineering
runtime contains Core and MCP, not Pi's agent dependencies.

The Pi package registers `./dist/pi-extension.js` and the bundled
`./skills/twincat-ads` skill directory. It accepts configuration through:

- `--plc-config ./plc.config.json`
- `PI_TWINCAT_ADS_CONFIG=./plc.config.json`
- `PI_TWINCAT_ADS_CONFIG_JSON='{"connectionMode":"router",...}'`

For live local checks without a Pi host, use the built package smoke runner:

```bash
npm run smoke:local -- --config ./local.config.json --symbol MAIN.someValue --watch-symbol MAIN.someValue
```

See `packages/pi/README.md`, `docs/local-dev-test.md`, and
`docs/manual-smoke-test.md` for the full Pi flow.

## MCP Usage

Run the MCP server after build or install:

```bash
twincat-mcp --config ./plc.config.json
```

Config can also be supplied with `TWINCAT_ADS_CONFIG` or environment variables
such as `TWINCAT_ADS_TARGET_AMS_NET_ID`. MCP exposes PLC reads, writes,
symbol description, configured groups, watches, wait-until operations, NC
read-only axis diagnostics, IO read-only data point/group reads, and
TwinCAT-wide runtime diagnostics (`tc_state`, `tc_event_list`,
`tc_runtime_error_list`, `tc_log_read`, `tc_diagnose_errors`,
`tc_diagnose_runtime`) as tools. Watches are modeled as normal tools, not as MCP
resources or subscriptions yet.

See `packages/mcp/README.md` for tool names and configuration details.
Its ordinary ADS/configured-file catalog is distinct from the dedicated
[nine-tool bound child](packages/mcp/README.md#assistant-owned-bound-engineering-child).

## Migration

The former single-package `pi-twincat-ads` layout has been split into Core, Pi,
and MCP packages. Existing Pi users should keep installing `pi-twincat-ads`;
the package now depends on `twincat-mcp-core` internally. New non-Pi consumers
should use `twincat-mcp-core` directly or run `twincat-mcp`.

See `docs/migration.md` for package mapping and behavior notes.

## Release

For npm publication, release order is:

1. `twincat-mcp-core`
2. `pi-twincat-ads`
3. `twincat-mcp`

See `docs/release-flow.md` for publish checks, version policy, and the Pi npm
publish workflow. The published `engineering-v0.5.3` integration release uses
GitHub assets and does not trigger that npm chain.

## Repository

- Remote: [github.com/Auda29/twincat-mcp-mono](https://github.com/Auda29/twincat-mcp-mono)
- License: [MIT](LICENSE)
