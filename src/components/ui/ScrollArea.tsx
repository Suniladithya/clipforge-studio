import { forwardRef, type HTMLAttributes } from "react";
import { cn } from "@/lib/cn";

interface ScrollAreaProps extends HTMLAttributes<HTMLDivElement> {
  axis?: "y" | "x" | "both";
}

const AXIS = {
  y: "overflow-y-auto overflow-x-hidden",
  x: "overflow-x-auto overflow-y-hidden",
  both: "overflow-auto",
} as const;

/** Native scroll container that can shrink inside flex/grid parents. */
export const ScrollArea = forwardRef<HTMLDivElement, ScrollAreaProps>(function ScrollArea(
  { axis = "y", className, ...rest },
  ref,
) {
  return (
    <div
      ref={ref}
      className={cn("min-h-0 min-w-0 flex-1 overscroll-contain", AXIS[axis], className)}
      {...rest}
    />
  );
});
