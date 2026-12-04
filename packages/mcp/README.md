# twincat-mcp

MCP stdio server for TwinCAT ADS PLC operations.

This package exposes `twincat-mcp-core` runtime operations as Model Context
Protocol tools. MCP-specific protocol handling lives here; ADS domain behavior,
configuration validation, watches, and write gates live in `twincat-mcp-core`.

[Engineering 0.5.4](https://github.com/Auda29/twincat-mcp-mono/releases/tag/engineering-v0.5.4)
adds per-interface association interop diagnostics. Use its own integrity
receipt and source commit for adoption, not the prior hashes below. Default nine
tools, inactive source features and the unconfirmed incident cause are unchanged.
There is no new npm publication or functional interop-loading fix.

The prior Engineering 0.5.3 release is published as
[GitHub release assets](https://github.com/Auda29/twincat-mcp-mono/releases/tag/engineering-v0.5.3)
at commit `99de69b8cedec780a68a89a631132ea6eb76cf0b`, not as a new npm
publication. See [asset verification and release limits](../../docs/release-flow.md).

## Install

```bash
npm install -g twincat-mcp
```

Node.js 20 or newer is required.
The registry command above does not pin the GitHub-only 0.5.3 release. For those
exact bytes, verify and extract the released runtime archive, supply Node
separately and use `packages/mcp/dist/index.js` as its entry point. Do not enable
the host bootstrap manually with credentials from a configuration file.

## Bundled Skills

The package ships skills for agents that support npm-bundled skill discovery:

- `twincat-mcp-ads`: MCP-specific runtime/ADS tool guidance for PLC, NC, IO,
  watches, write gates, connection tools, and TwinCAT runtime diagnostics.
- `twincat-xae-project-guidelines`: agent-neutral guidance for offline TwinCAT
  XAE/Visual Studio project-file work, including PLC project XML, POUs, GVLs,
  DUTs, tasks, I/O devices, boxes, and terminals.

The MCP server provides tools. Skills are agent-side guidance for choosing those
tools, explaining results, and respecting the runtime/project-file safety
boundary.

The XAE skill source lives centrally under
`packages/skills/twincat-xae-project-guidelines`. It is copied into this package
by the MCP `prepack` lifecycle and removed again by `postpack`, so npm artifacts
contain the skill without maintaining a second manual copy.

## Run

```bash
twincat-mcp --config ./plc.config.json
```

Config can also be supplied with environment variables:

- `TWINCAT_ADS_CONFIG='{"connectionMode":"router",...}'`
- `TWINCAT_ADS_TARGET_AMS_NET_ID=192.168.1.120.1.1`
- `TWINCAT_ADS_TARGET_ADS_PORT=851`
- `TWINCAT_ADS_CONNECTION_MODE=router`
- `TWINCAT_ADS_READ_ONLY=true`
- `TWINCAT_ADS_WRITE_ALLOWLIST=MAIN.safeValue,MAIN.otherSafeValue`
- `TWINCAT_ADS_CONTEXT_SNAPSHOT_SYMBOLS=MAIN.someValue`
- `TWINCAT_ADS_NOTIFICATION_CYCLE_TIME_MS=250`
- `TWINCAT_ADS_MAX_NOTIFICATIONS=128`
- `TWINCAT_ADS_MAX_WAIT_UNTIL_MS=600000`

Direct mode additionally uses:

- `TWINCAT_ADS_ROUTER_ADDRESS`
- `TWINCAT_ADS_ROUTER_TCP_PORT`
- `TWINCAT_ADS_LOCAL_AMS_NET_ID`
- `TWINCAT_ADS_LOCAL_ADS_PORT`

## Example Config

```json
{
  "connectionMode": "router",
  "targetAmsNetId": "192.168.1.120.1.1",
  "targetAdsPort": 851,
  "readOnly": true,
  "writeAllowlist": [],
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

## Ordinary ADS and configured-file tools

The ordinary server uses the ADS configuration above. Its configured-file
engineering tools read saved files, not live editor buffers: `tc_list_workbenches`,
`tc_list_projects`, `tc_project_state`, `plc_list_pous`, `plc_read_pou`,
`plc_search_code`, `plc_describe_pou`, `plc_list_libraries` and
`plc_describe_library`. File-backed build calls and compiler-owned error/output
lists report unavailable; `tc_error_context` can return bounded saved-file text.
Editor state remains unknown. See [Engineering Backends](../../docs/engineering-backends.md)
for the complete distinction from the bound child.

- `plc_list_tasks` lists up to 200 saved task definitions for an optional
  project, including cycle times, ordered program calls, and identifiable PLC
  instance assignments.
- `plc_find_references` returns saved declarations and usages of a resolved
  symbol, including task entries and I/O mappings. Each item includes its
  binding confidence and a bounded source snippet with a file digest.
- `plc_get_call_hierarchy` returns one hop in the requested `callers` or
  `callees` direction. Definite edges are exact semantic calls and saved task
  entries. Up to 50 relevant unresolved call notes report dynamic dispatch,
  pointers, and external libraries. An exact edge to an interface method
  identifies its declaration, and a dynamic dispatch note flags the runtime
  implementation as unknown.
- `tc_list_io_links` lists saved I/O mappings with optional project, symbol,
  device, and direction filters. It returns up to 100 matches by default and
  accepts a limit from 1 to 200.
- `io_list_topology`, `io_describe_device`, and `io_describe_terminal` follow
  external TwinCAT I/O items within the configured project or solution.

Both semantic tools take a target with either `symbolId` or a case-insensitive
`name`. Use a qualified name such as `MAIN.fbDevice` or provide
`scopeObjectId` with an unqualified name. An ambiguous name returns candidate
IDs and an empty page. Specify `project` when multiple PLC projects are bound.
The tools export bare names and appear as `engineering_plc_find_references`
and `engineering_plc_get_call_hierarchy` when mounted under `engineering`.

Each semantic page defaults to 50 items and accepts a `limit` of 1 to 200.
Pass `nextCursor` as `cursor` to continue the same query. Restart without a
cursor if a saved edit changes the snapshot. Coordinates are one-based and
relative to the ST declaration or implementation. For `project_xml` evidence,
they locate the saved XML element. Check `coverage.status` before drawing
conclusions from an empty page. A graphical body appears in `nonStObjects`
and counts as skipped even when its declaration was indexed.

Connection:

- `ads_connect`
- `ads_disconnect`

PLC reads and state:

- `plc_list_symbols`
- `plc_describe_symbol`
- `plc_read`
- `plc_read_many`
- `plc_list_groups`
- `plc_read_group`
- `plc_state`

`plc_state` includes ADS connection state, write gates, watch count, and a
readable PLC runtime status summary such as `Run` or `Stop`.

NC read-only:

- `nc_state`
- `nc_list_axes`
- `nc_read_axis_position`
- `nc_read_axis_status`
- `nc_read_axis`
- `nc_read_axis_many`
- `nc_read_error`

IO read-only:

- `io_list_groups`
- `io_read`
- `io_read_many`
- `io_read_group`

TwinCAT runtime diagnostics:

- `tc_state`
- `tc_event_list`
- `tc_runtime_error_list`
- `tc_log_read`
- `tc_diagnose_errors`
- `tc_diagnose_runtime`

Diagnostic tools use configured sources under `diagnostics`. The defaults target
the local Windows `Application` Event Log filtered for TwinCAT/Beckhoff entries;
when that API is unavailable, the result reports unavailable capability metadata
instead of failing server startup.

Prefer the individual tools for targeted investigation. Use
`tc_diagnose_errors` for a bounded first look at runtime errors, nearby events,
and log tail; use `tc_diagnose_runtime` for a compact TC/PLC/NC/IO runtime health
summary plus active runtime errors.

Writes and write gates:

- `plc_set_write_mode`
- `plc_get_write_mode`
- `plc_evaluate_write_access`
- `plc_write`

Watches:

- `plc_watch`
- `plc_wait_until`
- `plc_unwatch`
- `plc_list_watches`

Watches are modeled only as tools. They are not MCP resources or
subscriptions yet.

## Assistant-owned bound engineering child

Assistant starts a separate engineering child with one of four bootstrap flags.
The host sends the session, IDE and project binding with authentication material
through stdin and verifies requests over a local pipe.

| Profile | Bootstrap flag | Catalog asset | Tools |
| --- | --- | --- | ---: |
| Analysis | `--host-analysis-bootstrap-stdin` | `engineering-analysis-catalog.json` | 6 |
| Build | `--host-bootstrap-stdin` | `engineering-catalog.json` | 11 |
| Editor | `--host-editor-bootstrap-stdin` | `engineering-editor-catalog.json` | 17 |
| Debug | `--host-debug-bootstrap-stdin` | `engineering-debug-catalog.json` | 20 |

Analysis provides `tc_session_describe`, `tc_project_association`,
`plc_source_targets`, `plc_source_read`, `tc_ide_error_list` and
`tc_ide_output_read`. Source availability depends on the bound host's source
accessors. The IDE snapshots have their own provenance. The Error List accepts
an optional severity and limit. Build Output returns the most recent text,
up to 64 KiB.

Build adds `plc_build_project`, `tc_error_list`, `tc_output_read`,
`tc_operation_get` and `tc_operation_cancel`. Use the configuration and
platform reported by `tc_session_describe`. The host verifies the exact PLC
project and requires native approval before submission. Query the returned
operation ID for status, diagnostics or output. Each build evidence read
requires `targetOperationId`.

Editor adds `plc_source_preview`, `plc_source_apply`, `plc_source_apply_batch`,
`plc_source_rollback`, `plc_source_journal` and `plc_source_create` to Build.
Source mutations require native approval and the corresponding host capabilities.
A batch accepts up to 20 staged previews and creation specs in one native
review. It applies the items in order, stops at the first failure, and returns
the journal ID of each submitted edit.

Debug adds `plc_state`, `plc_read`, `plc_wait_until`, `plc_watch`,
`plc_unwatch`, `plc_list_watches`, `plc_list_symbols`,
`plc_describe_symbol` and `target_info` to Build. The native host grants
read-only ADS access to the bound online target. Symbol listing filters to the
grant scope before counting or paginating. The target information reflects the
live PLC runtime. The release receipt pins each catalog.

## Safety Model

MCP writes use the same three gates as the core and Pi package:

1. `readOnly=false` in config.
2. `plc_set_write_mode` sets runtime write mode to `enabled`.
3. The exact symbol name is present in `writeAllowlist`.

The default behavior is read-only.

## Development

```bash
npm run sync:skills -w twincat-mcp
npm run test:mcp
npm run build
npm run pack:mcp
```

`npm run pack:mcp` runs the MCP package `prepack`/`postpack` hooks and verifies
that shared skills are present in the package tarball while keeping the
repository source of truth under `packages/skills`.

For package-level checks:

```bash
npm run check -w twincat-mcp
npm run test -w twincat-mcp
```
