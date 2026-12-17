// Older imports store the location name inside generated timeline and activity
// messages. Preserve carrier names such as "Amazon Locker" and custom places.
export function packageLocationText(text: string | null | undefined): string {
  return (text ?? "").replace(/^\s*((?:Processed - )?Stored in |Storage location changed to )?locker\s*$/i, "$1NextFab");
}
