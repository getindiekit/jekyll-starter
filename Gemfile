source "https://rubygems.org"

ruby ">= 3.1"

gem "jekyll", "~> 4.4"

# Jekyll 4.4 pulls in liquid 4.0.4, which requires bigdecimal. Ruby 3.4 no
# longer bundles it as a default gem, so `jekyll build` fails there with
# `cannot load such file -- bigdecimal` unless it is declared here.
gem "bigdecimal"
