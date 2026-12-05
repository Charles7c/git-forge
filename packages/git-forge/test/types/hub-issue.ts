import type {
  GitClient,
  GitHubIssueCloseReason,
  GiteeIssueWriteState,
  IssueState,
  Provider,
  UpdateIssueInput,
  UpdateIssueParams,
} from '@charles7c/git-forge';

/** Compile-only consumer fixture: this function is never invoked. */
export function hubUpdates(
  client: GitClient,
  provider: Provider,
  state: IssueState,
  reason: GitHubIssueCloseReason,
  native: GiteeIssueWriteState,
): void {
  const ref = { owner: 'sample', repo: 'demo', number: '0017' };
  const legacy: UpdateIssueParams = { ...ref, state };
  void client.updateIssue({ ...legacy, provider });
  const enriched: UpdateIssueInput = {
    ...ref,
    provider: 'github',
    state: 'closed',
    state_reason: reason,
  };
  void client.updateIssue(enriched);
  void client.updateIssue({ ...ref, provider: 'github', status: 'In review', labels: [] });
  // @ts-expect-error Planning status requires a known GitHub provider.
  void client.updateIssue({ ...ref, provider, status: 'Todo' });
  // @ts-expect-error GitHub derives state from planning status.
  void client.updateIssue({ ...ref, provider: 'github', status: 'Done', state: 'open' });
  // @ts-expect-error A status write cannot also specify a closure reason.
  void client.updateIssue({ ...enriched, status: 'Done' });
  void client.updateIssue({ ...ref, provider: 'gitee', state: native });
  // @ts-expect-error A dynamic provider cannot promise Gitee state semantics.
  void client.updateIssue({ ...ref, provider, state: 'progressing' });
  // @ts-expect-error GitHub has no progressing state.
  void client.updateIssue({ ...ref, provider: 'github', state: 'progressing' });
  // @ts-expect-error Closure reasons do not apply to Gitee.
  void client.updateIssue({ ...ref, provider: 'gitee', state: 'closed', state_reason: reason });
  // @ts-expect-error A reason must accompany a close intent, not a reopen.
  void client.updateIssue({ ...ref, provider: 'github', state: 'open', state_reason: reason });
  // @ts-expect-error Rejected is read-only.
  void client.updateIssue({ ...ref, provider: 'gitee', state: 'rejected' });
  // @ts-expect-error The shared list filter remains normalized.
  void client.listIssues({ ...ref, provider: 'gitee', state: 'progressing' });
  // @ts-expect-error Native write intents did not extend createIssue.
  void client.createIssue({ ...ref, provider: 'gitee', title: 'sample', state: 'progressing' });
}
