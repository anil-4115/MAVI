import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import {
  createGroup,
  createPersonal,
  deleteGroup,
  deletePersonal,
  getGroup,
  getPersonal,
  listGroup,
  listPersonal,
  pauseGroup,
  pausePersonal,
  resumeGroup,
  resumePersonal,
  summaryGroup,
  summaryPersonal,
  updateGroup,
  updatePersonal,
} from "./budget.controller.js";

const router = Router();

router.use(authenticate);

/* Personal budgets */
router.post("/budgets/personal", createPersonal);
router.get("/budgets/personal", listPersonal);
router.get("/budgets/personal/summary", summaryPersonal);
router.get("/budgets/personal/:budgetId", getPersonal);
router.patch("/budgets/personal/:budgetId", updatePersonal);
router.delete("/budgets/personal/:budgetId", deletePersonal);
router.post("/budgets/personal/:budgetId/pause", pausePersonal);
router.post("/budgets/personal/:budgetId/resume", resumePersonal);

/* Group budgets (summary declared before :budgetId) */
router.post("/groups/:groupId/budgets", createGroup);
router.get("/groups/:groupId/budgets", listGroup);
router.get("/groups/:groupId/budgets/summary", summaryGroup);
router.get("/groups/:groupId/budgets/:budgetId", getGroup);
router.patch("/groups/:groupId/budgets/:budgetId", updateGroup);
router.delete("/groups/:groupId/budgets/:budgetId", deleteGroup);
router.post("/groups/:groupId/budgets/:budgetId/pause", pauseGroup);
router.post("/groups/:groupId/budgets/:budgetId/resume", resumeGroup);

export default router;
