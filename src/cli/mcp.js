// `mcp`: the MCP server over stdio.

export async function mcp(cfg) {
  const m = await import('../mcp.js');
  await m.serve(cfg);
}
