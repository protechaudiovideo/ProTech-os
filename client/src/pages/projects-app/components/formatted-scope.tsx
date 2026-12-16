import React from "react";
import { parseScopeBlocks } from "@shared/projects/scope-blocks";

function InlineText({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((part, index) =>
        part.startsWith("**") && part.endsWith("**") ? (
          <strong key={index} className="font-semibold text-foreground">
            {part.slice(2, -2)}
          </strong>
        ) : (
          <React.Fragment key={index}>{part}</React.Fragment>
        ),
      )}
    </>
  );
}

// Renders a stored plain-text scope with bold headers and bulleted items.
// Display only: the stored text is never changed, and nothing is rendered as raw HTML.
export function FormattedScope({ value }: { value: string }) {
  const blocks = parseScopeBlocks(value);
  return (
    <div className="text-foreground/90" data-testid="formatted-scope">
      {blocks.map((block, index) => {
        if (block.kind === "title") {
          return (
            <h2 key={index} className="mb-2 mt-0 text-base font-bold text-foreground" data-testid="scope-title">
              {block.text}
            </h2>
          );
        }
        if (block.kind === "heading") {
          return (
            <h3 key={index} className="mb-1.5 mt-5 text-sm font-bold text-foreground first:mt-0" data-testid="scope-heading">
              {block.text}
            </h3>
          );
        }
        const List = block.kind === "numbered" ? "ol" : "ul";
        return (
          <List
            key={index}
            className={`my-2 space-y-1 pl-5 text-sm leading-relaxed ${block.kind === "numbered" ? "list-decimal" : "list-disc"}`}
          >
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex} className="whitespace-pre-wrap">
                <InlineText text={item} />
              </li>
            ))}
          </List>
        );
      })}
    </div>
  );
}
