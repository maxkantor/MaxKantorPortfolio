import { useRouter } from '../utils/router';

const Footer = () => {
  const { navigate } = useRouter();

  return (
    <footer className="footer">
      <div className="container footer__inner">
        <div className="footer__left">
          <p className="footer__name">Max Kantor</p>
          <p className="footer__tagline">Software Engineering Leadership · AI · Cloud · SaaS</p>
        </div>

        <div className="footer__center">© 2026 Max Kantor</div>

        <nav className="footer__right" aria-label="Footer links">
          <button
            type="button"
            className="footer__link footer__link--btn"
            onClick={() => navigate('/consulting', { source: 'footer' })}
          >
            Consulting
          </button>
          <span className="footer__dot" aria-hidden="true">
            •
          </span>
          <a
            className="footer__link"
            href="https://www.linkedin.com/in/maxim-kantor-0a423125/"
            target="_blank"
            rel="noopener noreferrer"
          >
            LinkedIn
          </a>
          <span className="footer__dot" aria-hidden="true">
            •
          </span>
          <a
            className="footer__link"
            href="https://github.com/maxkantor"
            target="_blank"
            rel="noopener noreferrer"
          >
            GitHub
          </a>
          <span className="footer__dot" aria-hidden="true">
            •
          </span>
          <a className="footer__link" href="mailto:contact@maxkantorportfolio.com">
            Email
          </a>
        </nav>
      </div>
    </footer>
  );
};

export default Footer;
