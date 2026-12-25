// Floating-label input per BRAND §7 (peer + label transform; visible focus ring).
type Props = {
  id: string;
  name: string;
  label: string;
  type?: string;
  autoComplete?: string;
  required?: boolean;
  inputMode?: "numeric" | "email";
  maxLength?: number;
  pattern?: string;
  defaultValue?: string;
};

export function FloatingInput({
  id,
  name,
  label,
  type = "text",
  autoComplete,
  required,
  inputMode,
  maxLength,
  pattern,
  defaultValue,
}: Props) {
  return (
    <div className="relative">
      <input
        id={id}
        name={name}
        type={type}
        autoComplete={autoComplete}
        required={required}
        inputMode={inputMode}
        maxLength={maxLength}
        pattern={pattern}
        defaultValue={defaultValue}
        placeholder=" "
        className="peer w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-4 pt-6 pb-2 text-body-md text-on-surface outline-none focus:border-focus focus:ring-2 focus:ring-focus"
      />
      <label
        htmlFor={id}
        className="pointer-events-none absolute left-4 top-4 text-on-surface-variant transition-all peer-focus:top-2 peer-focus:text-label-md peer-focus:text-focus peer-[:not(:placeholder-shown)]:top-2 peer-[:not(:placeholder-shown)]:text-label-md"
      >
        {label}
      </label>
    </div>
  );
}
