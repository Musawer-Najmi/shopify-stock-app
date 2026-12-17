/** Calm centred page message: empty, error and signed-out states. */
export default function Message({ title, body, action }) {
  return (
    <div className="message" role="status">
      <h2>{title}</h2>
      <p className="muted">{body}</p>
      {action}
    </div>
  );
}
