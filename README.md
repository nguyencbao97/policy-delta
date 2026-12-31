# PolicyDelta

[**Try the live demo**](https://nguyencbao97.github.io/policy-delta/) · [Download the offline viewer](https://github.com/nguyencbao97/policy-delta/raw/refs/heads/main/docs/index.html) · [View CI runs](https://github.com/nguyencbao97/policy-delta/actions/workflows/verify.yml)

**Review Microsoft Entra Conditional Access changes before signing off on a rollout.** PolicyDelta compares two Microsoft Graph exports, shows the exact fields that changed and checks the current configuration against rules you define. The CLI and the browser use the same JavaScript engine.

I built this around a question that comes up when troubleshooting sign-ins. A policy is still enabled, and both MFA and device compliance are still listed. Does it still require both?

![Changing one grant from AND to OR lets two additional combinations satisfy it. The data is fictional.](docs/grant-impact.svg)

## Walk through the demo

The two fictional snapshots each contain **12 policies**. Eight are unchanged. Three were modified, one was removed and one was added. PolicyDelta matches IDs, so a rename stays a single change.

1. Select **Require compliant devices**. The only changed field is `grantControls.operator`. Two of four test combinations now satisfy the grant. A person on a noncompliant device who satisfies MFA is one example.
2. Open **Block legacy authentication**. Its state changed to report-only. Confirm the change window and check for another policy covering those sign-ins.
3. Select **Require MFA for administrators**. A new group was excluded. Compare the group ID with the approved exception list.
4. Open **Baseline checks**. Three checks fail and the guest MFA check passes. The sample failures are deliberate. Try comparing the current file with itself to see how existing drift can survive an ordinary diff.

The public demo runs on synthetic data only. For local comparisons, download the HTML file, open it in a desktop browser and select **Compare files**. Use the two [example snapshots and optional checks](examples/) to reproduce the demo. **Export JSON** saves the complete report, including results hidden by filters.

## Run from a terminal

Use Node.js 22 or 24. The CLI and viewer have no runtime package dependencies. No sign-in is needed for the examples.

```sh
git clone https://github.com/nguyencbao97/policy-delta.git
cd policy-delta
npm run demo
npm test
```

Use a severity threshold or enforce the settings in a checks file. These two commands intentionally return exit code 2.

```sh
node src/cli.cjs examples/before.json examples/after.json --fail-on high
node src/cli.cjs examples/after.json examples/after.json --checks examples/checks.json --json
```

The second command produces **zero changes and three failed checks**. The approved settings are evaluated against the current snapshot, even when the baseline already contains the same error.

| Option | Behavior |
| --- | --- |
| `--json` | Write the full machine-readable report to standard output. Human-readable output shortens long values. |
| `--fail-on high` | Flag a high-priority change. |
| `--fail-on review` | Flag high or review changes. |
| `--fail-on any` | Flag any change, including informational updates. |
| `--checks FILE` | Flag any failed rule on the current snapshot, independently of the severity threshold. |

Exit **0** means the comparison ran and no configured threshold or check failed. Exit **1** indicates invalid input, file or arguments. Exit **2** signals a configured threshold match or a failed check.

## Define a baseline

Start with [checks.json](examples/checks.json). Each rule requires a unique name, a stable policy ID and one or more exact field expectations. The following example pins the grant operator and both controls to the synthetic device policy.

```json
{
  "version": 1,
  "rules": [{
    "name": "Require MFA and device compliance",
    "policyId": "bb2707e3-44a5-5ebd-b7f9-26b2429c7473",
    "expect": {
      "state": "enabled",
      "grantControls.operator": "AND",
      "grantControls.builtInControls": ["compliantDevice", "mfa"]
    }
  }]
}
```

Use dotted property names. Each expected value must match the entire value at that path after normalization. Missing policies and fields fail, including fields expected to contain an explicit null. Unlisted fields remain outside the check. Store real check files privately and review them separately from proposed policy changes.

## Capture snapshots with PowerShell

This optional step requires authorization for the tenant, PowerShell 7, the [Microsoft.Graph.Authentication module](https://learn.microsoft.com/en-us/powershell/microsoftgraph/installation), delegated `Policy.Read.All` consent and a supported Entra role such as Security Reader. The supplied exporter targets the Microsoft global cloud.

Run the first command before a planned change and the second after it. Use the same tenant and a private directory outside the repository. Add `-TenantId` with the directory GUID to select a specific tenant.

```powershell
pwsh -NoProfile -File ./scripts/Export-CaSnapshot.ps1 -Path ../before.json
pwsh -NoProfile -File ./scripts/Export-CaSnapshot.ps1 -Path ../after.json
node src/cli.cjs ../before.json ../after.json --fail-on high
```

The [exporter](scripts/Export-CaSnapshot.ps1) reads policies with Graph v1.0 GET requests, follows validated pagination links, signs out and writes a new file. It refuses to overwrite an existing file. The comparison engine and viewer run offline. No code in this project writes policies to Entra.

**Keep real data private.** Policy exports, check files, report downloads and console output can reveal tenant details, IDs and exception lists. Keep them out of public repositories, screenshots, issues and CI logs. The included workflow uses fictional data and mocked Graph responses only.

## How the comparison works

- **Validate inputs.** Use complete, unfiltered UTF-8 JSON exports of up to 5 MiB each. The parser accepts arrays and Graph objects with a `value` array. It rejects duplicate IDs, unsupported states, outstanding next links and mismatched declared counts. It cannot prove two files came from the same tenant or detect every filtered export.
- **Normalize and compare.** The engine ignores top-level creation and modification times and OData annotations. It sorts known assignment and control lists. Unknown arrays retain their order. Added and removed policies carry the normalized policy object in the JSON report.
- **Prioritize.** Losing enforcement, removing an enabled policy, removing a built-in grant control or switching from AND to OR with multiple built-in controls gets high priority. Most other enabled policy edits get review priority. Renames alone and changes confined to non-enforced policies are informational. One headline summarizes each policy. Review every changed field.
- **Simulate narrowly.** A four-row table appears only for a standalone AND/OR change on an enabled grant with exactly MFA and device compliance and no additional grant requirements. It assumes that the policy applies. It does not resolve group memberships, evaluate other policies or predict a final sign-in decision. Validate actual impact in Entra with What If and sign-in logs.

## Development and verification

| Command | Purpose |
| --- | --- |
| `npm test` | Run the Node.js engine, baseline and CLI tests. |
| `npm run build` | Rebuild the portable [viewer](docs/index.html) from the sources and three fixtures. |
| `npm run verify` | Check that the committed HTML matches the build. |
| `pwsh -NoProfile -File ./tests/export.test.ps1` | Exercise paging, cleanup, malformed links and overwrite protection using mocks. |
| `python tests/browser_smoke.py` | Exercise Chrome layouts, import, filtering and report parity. Requires Chrome and Playwright for Python. |

The [GitHub Actions workflow](.github/workflows/verify.yml) runs these checks on pushes and pull requests without tenant credentials.

### Microsoft documentation

[Graph list policies](https://learn.microsoft.com/en-us/graph/api/conditionalaccessroot-list-policies?view=graph-rest-1.0) · [Policy schema](https://learn.microsoft.com/en-us/graph/api/resources/conditionalaccesspolicy?view=graph-rest-1.0) · [Grant controls](https://learn.microsoft.com/en-us/graph/api/resources/conditionalaccessgrantcontrols?view=graph-rest-1.0) · [Policy evaluation](https://learn.microsoft.com/en-us/entra/identity/conditional-access/concept-conditional-access-policies) · [Report-only behavior](https://learn.microsoft.com/en-us/entra/identity/conditional-access/concept-conditional-access-report-only)
