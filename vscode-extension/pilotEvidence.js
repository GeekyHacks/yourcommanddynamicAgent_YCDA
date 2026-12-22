const REQUIRED_MODEL = 'deepseek/deepseek-v4-pro';
const REQUIRED_MODEL_NAME = 'DeepSeek V4 Pro';
const REQUIRED_USAGE_MODEL = 'deepseek-v4-pro';

function createPilotEvidence(chat, turnId) {
  let actualModel;
  let terminal;
  let failure;
  let toolCalls = 0;
  return {
    observe({ channel, action }) {
      if (channel !== chat || action?.turnId !== turnId) return;
      if (action.type === 'chat/usage' && typeof action.usage?.model === 'string') {
        actualModel = action.usage.model;
        if (actualModel !== REQUIRED_MODEL && actualModel !== REQUIRED_USAGE_MODEL) failure ||= 'wrong-model';
      }
      if (action.type === 'chat/toolCallStart') {
        toolCalls++;
        failure ||= 'unexpected-tool';
      }
      if (action.type === 'chat/error') failure ||= 'failed';
      if (action.type === 'chat/turnCancelled') {
        terminal = action.type;
        failure ||= 'cancelled';
      }
      if (action.type === 'chat/turnComplete' && !terminal) terminal = action.type;
    },
    result() {
      return {
        chat, turnId, actualModel, terminal, toolCalls,
        status: failure || (terminal ? (actualModel ? 'complete' : 'missing-model') : 'pending'),
      };
    },
  };
}

module.exports = { REQUIRED_MODEL, REQUIRED_MODEL_NAME, REQUIRED_USAGE_MODEL, createPilotEvidence };
