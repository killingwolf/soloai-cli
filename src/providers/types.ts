import type { Provider } from '@soloai/provider-core/contract';
import type { MRData } from '../types.js';

export {
  endedRequest,
  mergedAs,
  OrganizationNotFoundError,
  RepoCreatePermissionError,
  RepoNotFoundError,
} from '@soloai/provider-core/contract';

export type {
  CiStatus,
  CommitRef,
  MergedAs,
  OrgRepoInfo,
  PrCreateOptions,
  PullRequestLookup,
  PullRequestRecord,
  PullRequestRef,
  RepoInfo,
} from '@soloai/provider-core/contract';

/** Compatibility name while concrete providers remain under src/providers/. */
export type GitProvider = Provider<MRData>;
