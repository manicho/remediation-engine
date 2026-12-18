export interface PullRequestContext {
  readonly repository: string;
  readonly number: number;
  readonly headSha: string;
  readonly headRef: string;
  readonly baseSha: string;
  readonly baseRef: string;
  readonly author: string;
  readonly labels: readonly string[];
  readonly draft: boolean;
  /** Full name of the repository the head branch lives in (differs from `repository` for forks). */
  readonly headRepository: string;
}

export type PullRequestOrigin = 'same-repo' | 'fork';

export function pullRequestOrigin(pr: PullRequestContext): PullRequestOrigin {
  return pr.headRepository.toLowerCase() === pr.repository.toLowerCase() ? 'same-repo' : 'fork';
}
