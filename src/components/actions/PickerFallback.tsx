/** What stands in for the person picker while who the address names is looked up: it keeps that person in the form, so submitting early does not widen the filter to everyone. */
export function PickerFallback({ person }: { person: string }) {
  return (
    <>
      <input type="hidden" name="person" value={person} />
      <p className="text-[13px] text-hub-muted">Loading the person filter…</p>
    </>
  );
}
