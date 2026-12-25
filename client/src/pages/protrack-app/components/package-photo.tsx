import { useState } from "react";
import { ImageOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn, photoSrc } from "../lib/utils";

type PhotoProps = {
  path: string;
  alt: string;
  className: string;
  enlarged?: boolean;
  "data-testid"?: string;
};

export function PackagePhoto({ path, alt, className, enlarged, ...props }: PhotoProps) {
  const [failed, setFailed] = useState<string | null>(null);
  if (failed !== path) {
    return (
      <img {...props} src={photoSrc(path)} alt={alt} className={className}
        loading={enlarged ? "eager" : "lazy"} onError={() => setFailed(path)} />
    );
  }

  // A Replit import can include a photo reference before the original arrives.
  // Keep its place in the gallery and let a user retry without unlinking it.
  if (enlarged) {
    return (
      <div className="flex min-h-72 w-full flex-col items-center justify-center gap-2 bg-muted px-6 pb-20 pt-12 text-center">
        <ImageOff className="size-6 text-muted-foreground" aria-hidden />
        <p className="text-sm font-medium text-foreground">Photo unavailable</p>
        <p className="max-w-xs text-sm text-muted-foreground">
          For imported photos, trying again also checks the original ProTrack storage.
        </p>
        <Button type="button" variant="link" size="inline" className="min-h-11 px-4 underline" onClick={() => setFailed(null)}>
          Try again
        </Button>
      </div>
    );
  }

  const style = cn(className, "flex flex-col items-center justify-center gap-1 bg-muted text-xs text-muted-foreground");
  const icon = <ImageOff className="size-5" aria-hidden />;
  return <span role="img" className={style} aria-label={`${alt} unavailable`}>{icon}</span>;
}
