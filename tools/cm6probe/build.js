const esbuild = require("esbuild");
const path = require("path");

esbuild.buildSync({
  entryPoints: [path.join(__dirname, "src", "cm6-entry.js")],
  bundle: true,
  minify: true,
  format: "iife",
  target: ["chrome100", "edge100", "firefox100", "safari15"],
  outfile: path.join(__dirname, "dist", "cm6.min.js")
});

const fs = require("fs");
const out = path.join(__dirname, "dist", "cm6.min.js");
console.log(out, fs.statSync(out).size, "bytes");
