export const receiverPath = /^(?:\/(?:[^/~\u0000-\u001f]|~[01])+)+$/u;
export const treeJoinParametersSchema = {
  type: 'object',
  properties: {
    receiver_path: {
      type: 'string', maxLength: 512, pattern: receiverPath.source,
      description: 'Full JSON Pointer of the receiving container using technical names, including the main root name. No array indices.',
    },
    skip_root: {
      type: 'boolean',
      description: 'False inserts the attached root itself. True inserts its immediate children and requires a non-array attached root.',
    },
  },
  required: ['receiver_path', 'skip_root'],
  additionalProperties: false,
};
