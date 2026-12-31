# 0057. Polish runs approve at the close

Status: Accepted (2026-12-30)
Amends [0056](0056-direct-runs-and-the-proposed-route.md).

## Context

Small adjustments made while trying an app arrive one at a time. A **Quick run** and a **Direct run** stop when a change touches a screen, and both ask for the approval before the work starts. The requests do not exist at that point, and `approval.json` records a hash of the **Spec**.

## Decision

`/emet:run --polish` starts a **Polish run**: the **Coordinator** implements each request as its own commit, then asks for the one approval when the person closes the batch. The **Spec** and its one **Ticket** are created after that approval. Verify, assess, review by a fresh **Reviewer**, gate and landing are unchanged, and a `high` tier is a **Stop**. The **Route** proposal never names a Polish run.

## Consequences

- The person approves changes that already exist and can reject any of them; its commit is reverted.
- No **Claim** exists during the requests, so a clash with another **Run** shows only at the close.
- An abandoned batch leaves a local branch and nothing in the tracker.

## Alternatives considered

- **Approval at the start and at the close**: rejected because it breaks the single approval.
- **A ticket at the start**: rejected because an abandoned batch would leave an issue to close.
- **Parallel workers**: rejected because the requests tend to edit the same files.
- **Proposing the route automatically**: rejected because a request does not show that a testing session follows.
