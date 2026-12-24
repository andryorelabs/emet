### Requirement: The sync pull request opens only when main carries content develop lacks

Source: #978 S1

`emet promote` opens a `main` to `develop` sync pull request only when the `develop...main` comparison lists at least one changed file; merge commits alone do not count.

#### Scenario: Only merge commits differ

- **WHEN** `main` is ahead of `develop` by merge commits and the comparison lists no files
- **THEN** no sync pull request opens and `syncPrNumber` is `null`

#### Scenario: Main carries a changed file

- **WHEN** the comparison lists at least one file
- **THEN** the sync pull request opens

### Requirement: The sync pull request merges with the configured merge method

Source: #978 S2

The sync pull request merges with `pr.mergeMethod` (`squash`, `merge` or `rebase`, default `squash`), while the promote pull request keeps a merge commit.

#### Scenario: Squash-only develop

- **WHEN** `pr.mergeMethod` is `squash`
- **THEN** the sync merge call carries `--squash` and the promote merge call carries `--merge`

### Requirement: A skipped sync says why

Source: #978 S3

When no sync opens because only merge commits differ, the outcome and the journaled `promote` event carry a `syncReason` naming that cause.

#### Scenario: No content to bring back

- **WHEN** the comparison lists no files
- **THEN** `syncReason` is "develop already carries the content of main; only merge commits differ" and `syncMerged` is `false`

### Requirement: The promote hold marker lives under the git common directory

Source: #978 S4

`emet promote --spec <id> --hold` writes the marker at `<git common dir>/.emet/runs/<id>/no-promote`, and a spec is held when the marker exists there, at the earlier `promote hold marker` path or at the per-checkout legacy path.

#### Scenario: Hold written

- **WHEN** `--hold` runs
- **THEN** the marker exists at the first path

#### Scenario: Marker from an older emet

- **WHEN** only the earlier path holds a marker
- **THEN** the spec is held

### Requirement: Merges wait for the pull request's own checks

Source: #1141 S3

`emet promote` and `spec-branch land` merge only after checks created for the pull request itself have finished.

#### Scenario: Merges wait for the pull request's own checks

WHEN the first rollup holds only older green checks THEN the wait does not return `pass`.

### Requirement: Only the latest run of a check counts

Source: #1141 S4

Only the latest run of a check counts; a superseded cancelled run is not a failure.

#### Scenario: Only the latest run of a check counts

WHEN a cancelled run is followed by a successful one of the same check THEN the state is `pass`.

### Requirement: Promote resumes an open promotion

Source: #1141 S5

`emet promote` reuses an open promotion pull request, waits up to 120 minutes, reruns flakes once, and records `failedChecks` and any error.

#### Scenario: Promote resumes an open promotion

WHEN a promotion PR is already open THEN `promote` reuses it.
