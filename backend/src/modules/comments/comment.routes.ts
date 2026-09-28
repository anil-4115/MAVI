import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import {
  createGroup,
  createPersonal,
  deleteGroup,
  deletePersonal,
  listGroup,
  listPersonal,
} from "./comment.controller.js";

const router = Router();

router.use(authenticate);

/* Personal expense comments */
router.get("/expenses/personal/:expenseId/comments", listPersonal);
router.post("/expenses/personal/:expenseId/comments", createPersonal);
router.delete("/expenses/personal/:expenseId/comments/:commentId", deletePersonal);

/* Group expense comments */
router.get("/groups/:groupId/expenses/:expenseId/comments", listGroup);
router.post("/groups/:groupId/expenses/:expenseId/comments", createGroup);
router.delete("/groups/:groupId/expenses/:expenseId/comments/:commentId", deleteGroup);

export default router;
