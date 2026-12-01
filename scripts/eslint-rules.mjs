function isNowCall(node) {
  return node?.type === 'CallExpression'
    && node.callee.type === 'MemberExpression'
    && node.callee.property.name === 'now'
    && ['performance', 'Date'].includes(node.callee.object.name)
}

function holdsNow(variable) {
  return variable.references.some(reference => isNowCall(reference.writeExpr))
}

function inBenchMode(node, sourceCode) {
  return sourceCode.getAncestors(node).some(({ type, callee }) =>
    type === 'CallExpression'
    && callee.type === 'CallExpression'
    && callee.callee.type === 'MemberExpression'
    && callee.callee.property.name === 'runIf'
    && /MODE\s*===\s*'bench'/u.test(sourceCode.getText(callee.arguments[0])))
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

export default {
  rules: {
    'no-elapsed-time': noElapsedTime,
  },
}
