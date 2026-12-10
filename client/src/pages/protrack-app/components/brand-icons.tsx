// The two brand marks the app took from react-icons (SiGoogle, SiAmazon), drawn here so ProTech OS needs no extra
// icon package. Google is the Simple Icons "G"; Amazon is a simplified "a" with the smile arrow.
export function SiGoogle({ className }: { className?: string }) {
  return (
    <svg role="img" viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d="M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z" />
    </svg>
  );
}

export function SiAmazon({ className }: { className?: string }) {
  return (
    <svg role="img" viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d="M13.9 6.2c-2.3.1-6.7.6-6.7 4.4 0 2.4 1.7 3.6 3.6 3.6 1.4 0 2.6-.6 3.4-1.6.6.9.8 1.2 1.8 2.1l1.6-1.4c-.7-.8-1.4-1.3-1.4-2.8V5.6C16.2 3.1 14.6 2 12.2 2 9.9 2 8 3.1 7.6 5.1l2.4.3c.2-1 1-1.5 2-1.5 1.5 0 1.9 1 1.9 2.1v.2zm0 2.4c0 1.8-1 3.2-2.4 3.2-1 0-1.6-.7-1.6-1.7 0-2 1.9-2.4 4-2.4v.9zM20.6 17.6C18.2 19.4 14.8 20.4 11.8 20.4c-4.1 0-7.8-1.5-10.6-4-.2-.2 0-.5.3-.3 3 1.8 6.8 2.8 10.6 2.8 2.6 0 5.5-.5 8.1-1.7.4-.2.8.2.4.4zm1-1.1c-.3-.4-2-.2-2.7-.1-.2 0-.3-.2-.1-.3 1.4-1 3.6-.7 3.9-.4.3.3-.1 2.6-1.4 3.7-.2.2-.4.1-.3-.1.3-.8.9-2.4.6-2.8z" />
    </svg>
  );
}
