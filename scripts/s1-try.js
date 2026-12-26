const { tsToPy } = require("./pxtc-node");
const src = `
function add(a: number, b: number) { return a + b }
let list = [1, 2, 3]
list.push(4)
let s = "abc"
let t = s.length + Math.round(2.5) + Math.floor(1.2) + Math.randomRange(0, 5) + Math.min(1, 2) + Math.max(1,2)
let u = s.charAt(1) + s.substr(0, 2) + parseInt("12") + Math.sqrt(4) + Math.pow(2, 3)
let x = 7 % 3
let y = x > 2 ? 1 : 0
let b = !(x == 1) || (y != 0)
for (let v of list) { t += v }
list.removeAt(0)
list.indexOf(3)
let arr2 = list.length
let tx = convertToText(42)
basic.showString(tx)
t = add(1, 2)
basic.forever(function () { y = y + 1; basic.pause(1) })
`;
tsToPy(src).then(r => console.log(r.diagnostics, r.py));
