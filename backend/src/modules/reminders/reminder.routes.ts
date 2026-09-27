import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import {
  createGroup,
  createPersonal,
  deleteGroup,
  deletePersonal,
  generateNowGroup,
  generateNowPersonal,
  getGroup,
  getPersonal,
  listGroup,
  listPersonal,
  pauseGroup,
  pausePersonal,
  resumeGroup,
  resumePersonal,
  updateGroup,
  updatePersonal,
} from "./reminder.controller.js";

const router = Router();

router.use(authenticate);

/* Personal reminders */
router.post("/reminders/personal", createPersonal);
router.get("/reminders/personal", listPersonal);
router.get("/reminders/personal/:reminderId", getPersonal);
router.patch("/reminders/personal/:reminderId", updatePersonal);
router.delete("/reminders/personal/:reminderId", deletePersonal);
router.post("/reminders/personal/:reminderId/pause", pausePersonal);
router.post("/reminders/personal/:reminderId/resume", resumePersonal);
router.post("/reminders/personal/:reminderId/generate-now", generateNowPersonal);

/* Group reminders */
router.post("/groups/:groupId/reminders", createGroup);
router.get("/groups/:groupId/reminders", listGroup);
router.get("/groups/:groupId/reminders/:reminderId", getGroup);
router.patch("/groups/:groupId/reminders/:reminderId", updateGroup);
router.delete("/groups/:groupId/reminders/:reminderId", deleteGroup);
router.post("/groups/:groupId/reminders/:reminderId/pause", pauseGroup);
router.post("/groups/:groupId/reminders/:reminderId/resume", resumeGroup);
router.post("/groups/:groupId/reminders/:reminderId/generate-now", generateNowGroup);

export default router;