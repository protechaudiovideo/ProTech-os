import ts from 'typescript';

const verbs = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'head', 'options']);

export interface Route {
  key: string;
  line: number;
  review?: string;
}

// Inspect source, including legacy routers that are only initialized on first use.
// A path must start with "/" so Map.get, request.get('header'), etc. don't count.
export function routesIn(file: string, text: string): Route[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const routes: Route[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { name, expression } = node.expression;
      const path = node.arguments[0];
      if (verbs.has(name.text) && path && ts.isStringLiteralLike(path) && path.text.startsWith('/')) {
        const statement = ts.findAncestor(node, ts.isStatement) ?? node;
        const review = statement.getFullText(source).slice(0, statement.getLeadingTriviaWidth(source))
          .match(/\/\/\s*@mcp[ \t]+([^\r\n]+)/)?.[1].trim();
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        routes.push({ key: expression.getText(source) + ' ' + name.text.toUpperCase() + ' ' + path.text, line, review });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return routes;
}

export function reviewRoutes(routes: Route[], existing: string[], registered: (name: string) => boolean) {
  const errors: string[] = [];
  const remaining = [...existing];
  for (const { key, line, review } of routes) {
    const prefix = line + ' ' + key;
    if (review) {
      if (/^skip\s+\S.+/.test(review)) continue;
      for (const name of review.split(/[,\s]+/)) {
        if (!registered(name)) errors.push(prefix + ' — unknown MCP tool ' + name);
      }
    } else {
      const index = remaining.indexOf(key);
      if (index < 0) errors.push(prefix + ' — needs MCP review');
      else remaining.splice(index, 1);
    }
  }
  return errors;
}
