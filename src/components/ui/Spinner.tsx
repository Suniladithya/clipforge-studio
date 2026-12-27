import { cn } from "@/lib/cn";

interface SpinnerProps {
  size?: number;
  className?: string;
  label?: string;
}

/** CSS-only spinner (one rotating border; cheap to animate on the GPU). */
export function Spinner({ size = 16, className, label = "Loading" }: SpinnerProps) {
  return (
    <span
      role="status"
      aria-label={label}
      className={cn("inline-block animate-spin rounded-full border-2 border-current border-r-transparent", className)}
      style={{ width: size, height: size }}
    />
  );
}
