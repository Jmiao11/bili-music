export type FieldBinding = Readonly<{
  value?: string;
  valueVersion?: number;
  checked?: boolean;
  checkedVersion?: number;
}>;

// A value write is explicit; unrelated attribute updates must preserve native drafts.
function applySettingsField(
  element: { value: string; checked?: boolean },
  value?: FieldBinding,
  previous?: FieldBinding,
): void {
  if (!value) return;
  if (value.valueVersion && value.valueVersion !== previous?.valueVersion) element.value = value.value ?? "";
  if (value.checkedVersion && value.checkedVersion !== previous?.checkedVersion) element.checked = value.checked ?? false;
}

export { applySettingsField };
