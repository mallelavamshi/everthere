import type { UseQueryResult } from '@tanstack/react-query';

/** Quiet loading, or the server's message with a retry; renders nothing once there is data. */
export function QueryState({ query }: { query: UseQueryResult<unknown> }) {
  if (query.isPending) return <p className="empty">Loading…</p>;
  if (query.isError) {
    return (
      <div role="alert">
        <p className="error">{query.error instanceof Error ? query.error.message : 'Something went wrong. Please try again.'}</p>
        <button type="button" onClick={() => void query.refetch()}>Try again</button>
      </div>
    );
  }
  return null;
}
