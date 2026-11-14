import { useState, type ComponentProps } from "react";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "./ui/utils";
import { Input } from "./ui/input";

type PasswordInputProps = Omit<ComponentProps<typeof Input>, "type"> & {
  visibilityLabel?: string;
  visibilityButtonClassName?: string;
};

export function PasswordInput({
  className,
  visibilityLabel = "password",
  visibilityButtonClassName,
  ...props
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative w-full" data-slot="password-input">
      <Input
        {...props}
        type={visible ? "text" : "password"}
        className={cn("pr-12 pointer-coarse:pr-14", className)}
      />
      <button
        type="button"
        aria-label={`${visible ? "Hide" : "Show"} ${visibilityLabel}`}
        aria-pressed={visible}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setVisible((previous) => !previous)}
        className={cn(
          "absolute right-2 top-1/2 inline-flex size-8 pointer-coarse:size-11 pointer-coarse:right-1 -translate-y-1/2 items-center justify-center rounded-md text-fg-secondary transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-offset-2",
          visibilityButtonClassName,
        )}
      >
        {visible
          ? <Eye aria-hidden="true" className="size-4" data-icon="eye" />
          : <EyeOff aria-hidden="true" className="size-4" data-icon="eye-off" />}
      </button>
    </div>
  );
}
