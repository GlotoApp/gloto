export const getOrderTrackingPath = (trackingToken) =>
  trackingToken
    ? `/marketplace/s/${encodeURIComponent(trackingToken)}`
    : null;

export const getOrderTrackingUrl = (trackingToken) => {
  const path = getOrderTrackingPath(trackingToken);
  if (!path || typeof window === "undefined") return null;
  return new URL(path, window.location.origin).toString();
};
