import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { wrap } from '../errors.js';
import { composeDescription, platformSummary, WRITE_NOTE } from './descriptions.js';
import type { ToolContext } from './index.js';
import { repoSchemas, z } from './schemas.js';

/** Register ID-addressed conversation comments, deliberately excluding review comments. */
export function registerCommentResource(
  server: McpServer,
  ctx: ToolContext,
  kind: 'Issue' | 'PullRequest',
): void {
  const domain = kind === 'Issue' ? 'issues' : 'pulls';
  const noun = kind === 'Issue' ? 'issue' : 'pull_request';
  const inputSchema = {
    ...repoSchemas,
    ...(kind === 'PullRequest'
      ? {
          pullNumber: z
            .number()
            .int()
            .positive()
            .optional()
            .describe(
              'Known parent PR number to verify when detail lacks an ordinary-comment discriminator.',
            ),
        }
      : {}),
    commentId: z
      .number()
      .int()
      .positive()
      .describe('ID of the ordinary conversation comment, not its parent number.'),
  };
  const describe = (operation: 'get' | 'update' | 'delete'): string =>
    composeDescription(
      {
        summary: `${operation === 'get' ? 'Reads' : operation === 'update' ? 'Updates' : 'Deletes'} one ${kind === 'Issue' ? 'issue' : 'pull request'} conversation comment by ID. Not a review comment.`,
        platforms: platformSummary(ctx.snapshot, `${domain}.${operation}Comment`),
        writes: operation !== 'get',
        notes: [
          'GitHub verifies the parent Issue/PR. Gitee and AtomGit verify ordinary PR comment identity, using a filtered parent list when necessary.',
          ...(operation === 'get' ? [] : [WRITE_NOTE]),
        ],
      },
      ctx.readonly,
    );
  server.registerTool(
    `git_get_${noun}_comment`,
    { description: describe('get'), inputSchema },
    (args) => wrap(() => ctx.client[`get${kind}Comment`](args)),
  );
  server.registerTool(
    `git_update_${noun}_comment`,
    { description: describe('update'), inputSchema: { ...inputSchema, body: z.string().min(1) } },
    (args) => wrap(() => ctx.client[`update${kind}Comment`](args)),
  );
  server.registerTool(
    `git_delete_${noun}_comment`,
    { description: describe('delete'), inputSchema },
    (args) =>
      wrap(async () => {
        await ctx.client[`delete${kind}Comment`](args);
        return { deleted: true };
      }),
  );
}
