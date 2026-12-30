function isNowCall(node) {
  return node?.type === 'CallExpression'
    && node.callee.type === 'MemberExpression'
    && node.callee.property.name === 'now'
    && ['performance', 'Date'].includes(node.callee.object.name)
}

function holdsNow(variable) {
  return variable.references.some(reference => isNowCall(reference.writeExpr))
}

function isProperty(node, name) {
  return node.type === 'MemberExpression' && !node.computed && node.property.name === name
}

function isEnvMode(node) {
  return isProperty(node, 'MODE')
    && isProperty(node.object, 'env')
    && node.object.object.type === 'MetaProperty'
    && node.object.object.meta.name === 'import'
    && node.object.object.property.name === 'meta'
}

function isBench(node) {
  return node.type === 'Literal' && node.value === 'bench'
}

function isBenchPredicate(node) {
  return node.type === 'BinaryExpression'
    && node.operator === '==='
    && ((isEnvMode(node.left) && isBench(node.right)) || (isBench(node.left) && isEnvMode(node.right)))
}

function inBenchMode(node, sourceCode) {
  return sourceCode.getAncestors(node).some(({ type, callee }) =>
    type === 'CallExpression'
    && callee.type === 'CallExpression'
    && isProperty(callee.callee, 'runIf')
    && callee.callee.object.type === 'Identifier'
    && callee.callee.object.name === 'describe'
    && callee.arguments.length === 1
    && isBenchPredicate(callee.arguments[0]))
}

const noElapsedTime = {
  meta: {
    type: 'problem',
    docs: { description: 'A test asserts the mechanism, not elapsed time.' },
    schema: [],
    messages: {
      elapsed: 'Do not measure elapsed time in a test: a loaded runner fails it for a reason that is not a regression. Assert the mechanism (step count, plan, fake timers), not elapsed time. Only a describe.runIf(import.meta.env.MODE === \'bench\') benchmark measures time.',
    },
  },
  create(context) {
    const { sourceCode } = context
    return {
      'BinaryExpression[operator="-"][right.type="Identifier"]': (node) => {
        if (!isNowCall(node.left))
          return
        let scope = sourceCode.getScope(node)
        let variable
        while (scope && !variable) {
          variable = scope.set.get(node.right.name)
          scope = scope.upper
        }
        if (variable && holdsNow(variable) && !inBenchMode(node, sourceCode))
          context.report({ node, messageId: 'elapsed' })
      },
    }
  },
}

const ownFileLink = /https?:\/\/(?:(?:www\.)?github\.com\/hannoeru\/kioku\/(?:blob|tree|raw|blame|edit)|raw\.githubusercontent\.com\/hannoeru\/kioku)\//gi
const allowedComment = /https?:\/\/|TODO\(#\d+\)|#__PURE__|^\/\s*<reference(?=\s|>)|^(?:eslint-disable(?:-next-line|-line)?|eslint-enable|@ts-(?:check|expect-error|ignore|nocheck)|@vitest-environment)(?=\s|$)|^(?:SPDX-License-Identifier|@license|Copyright)(?=[:\s]|$)/

const noNarrativeComment = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Code comments are limited to links, directives, issue references and license headers.' },
    schema: [],
    messages: {
      narrative: 'Delete this comment, or make the code say it with a clear name. Keep a comment only for a constraint the code cannot express, and give it a link to the source (an issue, a bug, the upstream documentation), or write TODO(#<issue>). A link to a file in this repository does not count.',
    },
  },
  create(context) {
    return {
      Program(node) {
        const comments = [
          ...context.sourceCode.getAllComments(),
          ...(node.templateBody?.comments ?? []),
        ]
        for (const comment of comments) {
          if (comment.type !== 'Shebang' && !allowedComment.test(comment.value.replace(ownFileLink, '').trim()))
            context.report({ loc: comment.loc, messageId: 'narrative' })
        }
      },
    }
  },
}

function isJsDoc(comment) {
  return comment.type === 'Block' && comment.value.startsWith('*') && comment.value !== '*'
}

const documentableTypes = new Set([
  'AccessorProperty',
  'BreakStatement',
  'ClassDeclaration',
  'ContinueStatement',
  'DebuggerStatement',
  'DoWhileStatement',
  'ExportAllDeclaration',
  'ExportDefaultDeclaration',
  'ExportNamedDeclaration',
  'ExportSpecifier',
  'ExpressionStatement',
  'ForInStatement',
  'ForOfStatement',
  'ForStatement',
  'FunctionDeclaration',
  'IfStatement',
  'ImportDeclaration',
  'ImportDefaultSpecifier',
  'ImportNamespaceSpecifier',
  'ImportSpecifier',
  'LabeledStatement',
  'MethodDefinition',
  'Property',
  'PropertyDefinition',
  'ReturnStatement',
  'StaticBlock',
  'SwitchStatement',
  'ThrowStatement',
  'TryStatement',
  'TSAbstractAccessorProperty',
  'TSAbstractMethodDefinition',
  'TSAbstractPropertyDefinition',
  'TSCallSignatureDeclaration',
  'TSConstructSignatureDeclaration',
  'TSDeclareFunction',
  'TSEnumDeclaration',
  'TSEnumMember',
  'TSExportAssignment',
  'TSImportEqualsDeclaration',
  'TSIndexSignature',
  'TSInterfaceDeclaration',
  'TSMethodSignature',
  'TSModuleDeclaration',
  'TSNamedTupleMember',
  'TSNamespaceExportDeclaration',
  'TSParameterProperty',
  'TSPropertySignature',
  'TSTypeAliasDeclaration',
  'TSTypeParameter',
  'VariableDeclaration',
  'VariableDeclarator',
  'WhileStatement',
  'WithStatement',
])

function isDocumentable(node) {
  return documentableTypes.has(node.type)
    || (node.type === 'SpreadElement' && node.parent.type === 'ObjectExpression')
    || (node.parent?.type !== 'TSTypeParameterInstantiation' && Boolean(node.parent?.params?.includes(node)))
}

function startWithDecorators(node) {
  return Math.min(node.range[0], ...(node.decorators ?? []).map(decorator => decorator.range[0]))
}

function isDetached(comment, sourceCode, documentableStarts) {
  let previous = comment
  let next
  do {
    next = sourceCode.getTokenAfter(previous, { includeComments: true })
    if (!next || next.loc.start.line - previous.loc.end.line > 1 || isJsDoc(next))
      return true
    previous = next
  } while (next.type === 'Block' || next.type === 'Line')
  return !documentableStarts.has(next.range[0])
}

const noDetachedJsdoc = {
  meta: {
    type: 'problem',
    docs: { description: 'A JSDoc block is directly before a statement or a declaration.' },
    schema: [],
    messages: {
      detached: 'Put this JSDoc block directly before the statement or declaration that it describes, or delete it. Only comments that are not JSDoc can be between them, and no blank line. A member, a parameter and an import or export specifier count as declarations. An expression, a type, a bare block, a `case` and a closing token do not. Write a file header as /* */.',
    },
  },
  create(context) {
    const { sourceCode } = context
    const documentableStarts = new Set()
    return {
      '*': (node) => {
        if (isDocumentable(node))
          documentableStarts.add(startWithDecorators(node))
      },
      'Program:exit': () => {
        for (const comment of sourceCode.getAllComments()) {
          if (isJsDoc(comment) && isDetached(comment, sourceCode, documentableStarts))
            context.report({ loc: comment.loc, messageId: 'detached' })
        }
      },
    }
  },
}

export default {
  rules: {
    'no-detached-jsdoc': noDetachedJsdoc,
    'no-elapsed-time': noElapsedTime,
    'no-narrative-comment': noNarrativeComment,
  },
}
