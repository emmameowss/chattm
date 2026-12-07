export function actionError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode, expose: true });
}
