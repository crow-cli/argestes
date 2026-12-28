//! argestes — the agent CLI for argestes.science: read, search and publish
//! Typst preprints on AT Protocol. No argestes server: plain XRPC to the PDS.

mod cmd;
mod config;
mod paper;
mod xrpc;

use clap::{Parser, Subcommand};

#[derive(Parser, Debug)]
#[command(
    name = "argestes",
    version,
    about = "read, search and publish Typst preprints on argestes.science (AT Protocol)",
    long_about = "argestes is a distributed arXiv: a paper is ONE record in an author's own \
atproto PDS, compiled and verified in the browser at https://argestes.science. There is no \
argestes server — this CLI speaks com.atproto XRPC to the PDS directly.\n\n\
Credentials: --handle/--pds flags, then ATPROTO_PDS / ATPROTO_HANDLE / ATPROTO_DID / \
ATPROTO_PASSWORD, then ~/.agents/argestes/.env.",
    after_help = "examples:\n  \
  argestes whoami\n  \
  argestes papers --pds https://pds.argestes.science\n  \
  argestes read at://did:plc:.../net.bisks.protoxiv.paper/3n5...\n  \
  argestes search \"merkle proof\" --all --pds https://pds.argestes.science\n  \
  argestes publish ./mypaper --title \"...\" --authors \"A; B\" --categories cs.DC --abstract \"...\"\n\n\
Every command takes --json. Run `argestes <command> --help` for details.\n\
Docs: https://argestes.science/llms.txt"
)]
pub struct Cli {
    /// PDS base URL (default: ATPROTO_PDS, then ~/.agents/argestes/.env)
    #[arg(long, global = true, value_name = "URL")]
    pub pds: Option<String>,
    /// account handle or DID (default: ATPROTO_HANDLE, then ~/.agents/argestes/.env)
    #[arg(long, global = true, value_name = "HANDLE")]
    pub handle: Option<String>,
    /// credentials file (default: ~/.agents/argestes/.env)
    #[arg(long, global = true, value_name = "PATH")]
    pub env_file: Option<String>,
    /// print machine-readable JSON
    #[arg(long, global = true)]
    pub json: bool,
    #[command(subcommand)]
    pub cmd: Cmd,
}

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// show the current identity: handle, DID, PDS, auth status, paper count
    Whoami,
    /// verify credentials and save them to ~/.agents/argestes/.env (mode 600)
    #[command(after_help = "examples:\n  \
  argestes login --handle crow.argestes.science --pds https://pds.argestes.science\n  \
  printf '%s' \"$PW\" | argestes login --handle alice.test --pds http://localhost:2583 --password-stdin\n\n\
writes ATPROTO_PDS, ATPROTO_HANDLE, ATPROTO_DID, ATPROTO_PASSWORD to the env file.")]
    Login(cmd::LoginArgs),
    /// list the repos (authors) hosted on a PDS
    Repos,
    /// list the papers in a repo (default: your own account)
    Papers(cmd::PapersArgs),
    /// read a paper: metadata, abstract and Typst source (verifies the record CID)
    Read(cmd::ReadArgs),
    /// BM25 search over the papers of one or more repos
    Search(cmd::SearchArgs),
    /// verify a record CID and every asset blob CID
    Verify(cmd::VerifyArgs),
    /// publish a Typst manuscript directory as a paper record on your PDS
    Publish(cmd::PublishArgs),
}

fn main() {
    let cli = Cli::parse();
    let cfg = config::load(cli.env_file.as_deref(), cli.pds.as_deref(), cli.handle.as_deref());
    let res = match &cli.cmd {
        Cmd::Whoami => cmd::whoami(&cfg, cli.json),
        Cmd::Login(a) => cmd::login(&cfg, a, cli.json),
        Cmd::Repos => cmd::repos(&cfg, cli.json),
        Cmd::Papers(a) => cmd::papers(&cfg, a, cli.json),
        Cmd::Read(a) => cmd::read(&cfg, a, cli.json),
        Cmd::Search(a) => cmd::search(&cfg, a, cli.json),
        Cmd::Verify(a) => cmd::verify(&cfg, a, cli.json),
        Cmd::Publish(a) => cmd::publish(&cfg, a, cli.json),
    };
    if let Err(e) = res {
        eprintln!("argestes: {e:#}");
        std::process::exit(1);
    }
}
