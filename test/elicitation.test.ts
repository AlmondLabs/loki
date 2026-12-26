import { describe, expect, test } from "bun:test";
import { decodeFormElicitationAnswers, formElicitationToQuestions } from "../daemon/acp/elicitation.ts";

describe("formElicitationToQuestions and decodeFormElicitationAnswers", () => {
  test("reads requestedSchema.required and collapses paired optional _other fields into the parent question", () => {
    const parsed = formElicitationToQuestions({
      message: "Two questions",
      requestedSchema: {
        type: "object",
        properties: {
          q1: {
            type: "string",
            title: "How should we close it out in Jira?",
            enum: ["Comment + transition to Deployed", "Comment only"],
          },
          q1_other: {
            type: "string",
            title: "Other",
          },
          q2: {
            type: "string",
            title: "How should restored crm_calls select its outbound DID?",
            oneOf: [
              { const: "optional_team", title: "Optional team with default" },
              { const: "single_did", title: "Pin single DID" },
            ],
          },
          q2_other: {
            type: "string",
            title: "Other (q2_other)",
          },
          notes: {
            type: "string",
            title: "Extra notes",
          },
          confirm: {
            type: "boolean",
            title: "Apply now?",
          },
        },
        required: ["q1"],
      },
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.input.questions).toHaveLength(4);
    expect(parsed?.input.questions.map((q) => q.question)).toEqual([
      "How should we close it out in Jira?",
      "How should restored crm_calls select its outbound DID?",
      "Extra notes",
      "Apply now?",
    ]);
    expect(parsed?.input.questions[0].required).toBeUndefined();
    expect(parsed?.input.questions[1].required).toBe(false);
    expect(parsed?.input.questions[2].required).toBe(false);
    expect(parsed?.input.questions[3]).toEqual({
      question: "Apply now?",
      options: [{ label: "Yes" }, { label: "No" }],
      allow_other: false,
      required: false,
    });

    const content = decodeFormElicitationAnswers(parsed?.fields ?? [], {
      answers: {
        "How should we close it out in Jira?": "Comment only",
        "How should restored crm_calls select its outbound DID?": "Use team header fallback",
      },
    });
    expect(content).toEqual({
      q1: "Comment only",
      q2_other: "Use team header fallback",
    });
  });

  test("required enum with an Other option sets both parent enum and companion _other when custom text is given", () => {
    const parsed = formElicitationToQuestions({
      message: "Pick mode",
      requestedSchema: {
        type: "object",
        properties: {
          mode: {
            type: "string",
            title: "Mode",
            oneOf: [
              { const: "fast", title: "Fast" },
              { const: "other", title: "Other" },
            ],
          },
          mode_other: {
            type: "string",
            title: "Custom mode",
          },
        },
        required: ["mode"],
      },
    });

    expect(parsed?.input.questions).toHaveLength(1);
    const content = decodeFormElicitationAnswers(parsed?.fields ?? [], {
      answers: { Mode: "Balanced" },
    });
    expect(content).toEqual({
      mode: "other",
      mode_other: "Balanced",
    });
  });

  test("array question with paired _other splits selected options from custom text", () => {
    const parsed = formElicitationToQuestions({
      message: "Pick targets",
      requestedSchema: {
        type: "object",
        properties: {
          targets: {
            type: "array",
            title: "Targets",
            items: {
              anyOf: [
                { const: "us-east", title: "US East" },
                { const: "eu-west", title: "EU West" },
              ],
            },
          },
          targets_other: {
            type: "string",
            title: "Other targets",
          },
        },
        required: ["targets"],
      },
    });

    expect(parsed?.input.questions).toHaveLength(1);
    const content = decodeFormElicitationAnswers(parsed?.fields ?? [], {
      answers: { Targets: "US East, ap-south" },
      answer_lists: { Targets: ["US East", "ap-south"] },
    });
    expect(content).toEqual({
      targets: ["us-east"],
      targets_other: "ap-south",
    });
  });
});
