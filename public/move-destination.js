export function savedMoveDestination(config) {
  return typeof config?.moveDestination === "string" ? config.moveDestination.trim() : "";
}
