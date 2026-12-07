import { createRouter } from "next-connect";
import controller from "infra/controller.js";

// Dispositivos não podem ser pausados nem excluídos pelo usuário: qualquer
// chamada a este endpoint responde 405 Method Not Allowed.
export default createRouter().handler(controller.errorHandlers);
