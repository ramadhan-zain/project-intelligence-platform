# GitLab webhook fixtures (T-095)

Request bodies GitLab sends to `POST /api/webhooks/gitlab` (header `X-Gitlab-Event` in brackets), written after
the GitLab webhook events reference and carrying the same values as their GitHub counterparts in
`tools/github_mock/fixtures/`, so `tests/integration/gitlab/webhooks.test.ts` can check both providers yield the
same platform events.

| File                          | Event                                      | GitHub counterpart                  |
| ----------------------------- | ------------------------------------------ | ----------------------------------- |
| `push.json`                   | Push Hook                                  | `push.json`                         |
| `push.new_branch.json`        | Push Hook (`before` all zeros)             | `create.branch.json`                |
| `merge_request.open.json`     | Merge Request Hook, `open`                 | `pull_request.opened.json`          |
| `merge_request.update.json`   | Merge Request Hook, `update` with `oldrev` | `pull_request.synchronize.json`     |
| `merge_request.approved.json` | Merge Request Hook, `approved`             | `pull_request_review.approved.json` |
| `merge_request.merge.json`    | Merge Request Hook, `merge`                | `pull_request.closed.merged.json`   |
| `merge_request.close.json`    | Merge Request Hook, `close`                | `pull_request.closed.unmerged.json` |
| `release.create.json`         | Release Hook, `create`                     | `release.published.json`            |

GitLab has no "changes requested" hook action, so `pull_request_review.changes_requested.json` has no counterpart.
